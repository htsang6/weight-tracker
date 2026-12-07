import { timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { average, CAPTURE_SAMPLES, toGrams, validCalibration } from '../web/sensor.mjs';

const publicHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store',
};
const hexToken = /^[0-9a-f]{64}$/i;
const calibrationPassphrase = /^[a-z0-9._~-]{12,128}$/i;
const MAX_READING_AGE_MS = 45000;
const operatorHeaders = {
  ...publicHeaders,
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '600',
};

function authorize(request, token) {
  if (!token) {
    return new Response('Credential not configured', { status: 503, headers: publicHeaders });
  }
  const authorization = Buffer.from(request.headers.get('Authorization') ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  if (authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) {
    return new Response('Unauthorized', { status: 401, headers: publicHeaders });
  }
  return null;
}

function authorizeOperator(request, env) {
  const token = env.CALIBRATION_TOKEN;
  const configured = calibrationPassphrase.test(token ?? '') && token !== env.DEVICE_TOKEN;
  return authorize(request, configured ? token : null);
}

function readState(env) {
  return env.DB.prepare(`
    SELECT samples, started_at AS startedAt, sampled_at AS sampledAt,
           received_at AS receivedAt, offset, factor, revision,
           box_count AS boxCount, box_weight_grams AS boxWeightGrams,
           box_tolerance_grams AS toleranceGrams, box_baseline_raw AS baselineRaw,
           box_candidate_raw AS candidateRaw, inventory_revision AS inventoryRevision
    FROM tracker_state WHERE id = 1
  `).first();
}

function publicInventory(state) {
  return {
    boxCount: state.boxCount,
    boxWeightGrams: state.boxWeightGrams,
    toleranceGrams: state.toleranceGrams,
    revision: state.inventoryRevision,
  };
}

function settledRaw(samples, factor, toleranceGrams) {
  const spread = Math.max(...samples) - Math.min(...samples);
  return Math.abs(spread / factor) <= toleranceGrams ? average(samples) : null;
}

function boxChange(raw, state) {
  const grams = (raw - state.baselineRaw) / state.factor;
  const change = Math.round(grams / state.boxWeightGrams);
  const total = state.boxCount + change;
  return Number.isSafeInteger(total) && total >= 0 &&
    Math.abs(grams - change * state.boxWeightGrams) <= state.toleranceGrams ? change : 0;
}

function countBoxes(state, samples, startedAt, sampledAt) {
  const unchanged = { boxCount: state.boxCount, baselineRaw: state.baselineRaw, candidateRaw: null };
  if (state.boxCount === null || !validCalibration(state)) return unchanged;
  const raw = settledRaw(samples, state.factor, state.toleranceGrams);
  if (raw === null) return unchanged;
  const change = boxChange(raw, state);
  if (!change) return unchanged;

  // Confirm the step on a second settled capture before moving the reference load.
  if (state.candidateRaw !== null && state.sampledAt <= startedAt &&
      sampledAt - state.sampledAt <= MAX_READING_AGE_MS &&
      Math.abs((raw - state.candidateRaw) / state.factor) <= state.toleranceGrams &&
      change === boxChange(state.candidateRaw, state)) {
    return { boxCount: state.boxCount + change, baselineRaw: raw, candidateRaw: null };
  }
  return { ...unchanged, candidateRaw: raw };
}

async function latest(env) {
  try {
    const state = await readState(env);
    const calibration = validCalibration(state) ? { offset: state.offset, factor: state.factor } : null;
    let reading = null;
    if (state.samples) {
      const samples = JSON.parse(state.samples);
      const averaged = average(samples.slice(-5));
      const grams = calibration ? toGrams(averaged, calibration) : null;
      reading = {
        samples, averaged, grams: Number.isFinite(grams) ? grams : null,
        startedAt: state.startedAt, sampledAt: state.sampledAt, receivedAt: state.receivedAt,
      };
    } else {
      reading = await env.DB.prepare(
        'SELECT grams, received_at AS receivedAt FROM latest_reading WHERE id = 1',
      ).first();
    }
    return Response.json({
      inventory: publicInventory(state), reading, calibration,
      revision: state.revision, serverTime: Date.now(),
    }, { headers: publicHeaders });
  } catch {
    return new Response('Reading unavailable', { status: 503, headers: publicHeaders });
  }
}

async function ingest(request, env) {
  const denied = authorize(request, hexToken.test(env.DEVICE_TOKEN ?? '') ? env.DEVICE_TOKEN : null);
  if (denied) return denied;

  const payload = await request.json().catch(() => null);
  const receivedAt = Date.now();
  const { samples, startedAt, sampledAt } = payload ?? {};
  if (!Array.isArray(samples) || samples.length !== CAPTURE_SAMPLES ||
      !samples.every(value => Number.isInteger(value) && value > -8388608 && value < 8388607) ||
      !Number.isSafeInteger(startedAt) || !Number.isSafeInteger(sampledAt) ||
      sampledAt - startedAt < 3000 || sampledAt - startedAt > 12000 ||
      sampledAt < receivedAt - 30000 || sampledAt > receivedAt + 5000) {
    return new Response('Expected fresh HX711 samples and capture timestamps', { status: 400 });
  }

  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const state = await readState(env);
      if (state.sampledAt !== null && state.sampledAt >= sampledAt) {
        return new Response(null, { status: 204 });
      }
      const { boxCount, baselineRaw, candidateRaw } = countBoxes(state, samples, startedAt, sampledAt);
      // Persist the reading and its inventory change together, against the same snapshot.
      const saved = await env.DB.prepare(`
        UPDATE tracker_state
        SET samples = ?, started_at = ?, sampled_at = ?, received_at = ?,
            box_count = ?, box_baseline_raw = ?, box_candidate_raw = ?
        WHERE id = 1 AND sampled_at IS ? AND revision = ? AND inventory_revision = ?
        RETURNING id
      `).bind(JSON.stringify(samples), startedAt, sampledAt, receivedAt,
        boxCount, baselineRaw, candidateRaw,
        state.sampledAt, state.revision, state.inventoryRevision).first();
      if (saved) return new Response(null, { status: 204 });
    }
  } catch {
    return new Response('Upload unavailable', { status: 503 });
  }
  return new Response('Upload unavailable', { status: 503 });
}

async function calibrate(request, env) {
  const headers = {
    ...operatorHeaders,
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
  };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (!['GET', 'PUT'].includes(request.method)) {
    return new Response(null, { status: 405, headers: { ...headers, Allow: 'GET, PUT, OPTIONS' } });
  }
  const denied = authorizeOperator(request, env);
  if (denied) return denied;
  if (request.method === 'GET') return new Response(null, { status: 204, headers });

  const payload = await request.json().catch(() => null);
  const { calibration, revision } = payload ?? {};
  if (!validCalibration(calibration) || calibration.offset <= -8388608 || calibration.offset >= 8388607 ||
      !Number.isFinite(toGrams(16777216, { offset: 0, factor: calibration.factor })) ||
      !Number.isSafeInteger(revision) || revision < 0) {
    return new Response('Invalid calibration or revision', { status: 400, headers });
  }

  try {
    const saved = await env.DB.prepare(`
      UPDATE tracker_state SET offset = ?, factor = ?, revision = revision + 1, box_candidate_raw = NULL
      WHERE id = 1 AND revision = ? RETURNING revision
    `).bind(calibration.offset, calibration.factor, revision).first();
    if (!saved) return new Response('Calibration changed in another session', { status: 409, headers });
    return Response.json({ calibration: { offset: calibration.offset, factor: calibration.factor }, revision: saved.revision }, { headers });
  } catch {
    return new Response('Calibration unavailable', { status: 503, headers });
  }
}

async function configureInventory(request, env) {
  const headers = { ...operatorHeaders, 'Access-Control-Allow-Methods': 'PUT, OPTIONS' };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'PUT') {
    return new Response(null, { status: 405, headers: { ...headers, Allow: 'PUT, OPTIONS' } });
  }
  const denied = authorizeOperator(request, env);
  if (denied) return denied;

  const { boxCount, boxWeightGrams, toleranceGrams, revision } =
    await request.json().catch(() => null) ?? {};
  if ((boxCount !== null && (!Number.isSafeInteger(boxCount) || boxCount < 0)) ||
      !Number.isFinite(boxWeightGrams) || boxWeightGrams <= 0 ||
      !Number.isFinite(toleranceGrams) || toleranceGrams <= 0 || toleranceGrams >= boxWeightGrams / 2 ||
      !Number.isSafeInteger(revision) || revision < 0) {
    return new Response('Enter a whole box count and a tolerance below half the box weight.', { status: 400, headers });
  }

  try {
    const state = await readState(env);
    if (!validCalibration(state)) {
      return new Response('Calibrate the online scale before setting up box tracking.', { status: 422, headers });
    }
    if (boxCount === null && state.boxCount === null) {
      return new Response('Enter the number of boxes currently on the scale.', { status: 400, headers });
    }
    let baselineRaw = state.baselineRaw;
    if (boxCount !== null) {
      if (state.samples && Date.now() - state.sampledAt <= MAX_READING_AGE_MS) {
        baselineRaw = settledRaw(JSON.parse(state.samples), state.factor, toleranceGrams);
      } else {
        baselineRaw = null;
      }
      if (baselineRaw === null) {
        return new Response('Wait for a fresh, settled reading with the current boxes on the scale.', { status: 422, headers });
      }
    }
    const saved = await env.DB.prepare(`
      UPDATE tracker_state
      SET box_count = COALESCE(?, box_count), box_weight_grams = ?, box_tolerance_grams = ?,
          box_baseline_raw = ?, box_candidate_raw = NULL, inventory_revision = inventory_revision + 1
      WHERE id = 1 AND inventory_revision = ? AND revision = ? AND sampled_at IS ?
      RETURNING box_count AS boxCount, box_weight_grams AS boxWeightGrams,
                box_tolerance_grams AS toleranceGrams, inventory_revision AS revision
    `).bind(boxCount, boxWeightGrams, toleranceGrams, baselineRaw, revision, state.revision, state.sampledAt).first();
    if (!saved) {
      return new Response('Scale state changed during the save. Review the current settings and try again.', { status: 409, headers });
    }
    return Response.json({ inventory: saved }, { headers });
  } catch {
    return new Response('Inventory settings unavailable.', { status: 503, headers });
  }
}

export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/latest') {
      if (request.method === 'GET') return latest(env);
      return new Response(null, { status: 405, headers: { ...publicHeaders, Allow: 'GET' } });
    }
    if (pathname === '/api/readings') {
      if (request.method === 'POST') return ingest(request, env);
      return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    }
    if (pathname === '/api/calibration') return calibrate(request, env);
    if (pathname === '/api/inventory') return configureInventory(request, env);
    return new Response(null, { status: 404 });
  },
};
