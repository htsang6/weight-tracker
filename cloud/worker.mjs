import { timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { average, CAPTURE_SAMPLES, toGrams, validCalibration } from '../web/sensor.mjs';

const publicHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store',
};
const hexToken = /^[0-9a-f]{64}$/i;
const calibrationPassphrase = /^[a-z0-9._~-]{12,128}$/i;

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

async function latest(env) {
  try {
    const state = await env.DB.prepare(`
      SELECT samples, started_at AS startedAt, sampled_at AS sampledAt,
             received_at AS receivedAt, offset, factor, revision
      FROM tracker_state WHERE id = 1
    `).first();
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
    return Response.json({ reading, calibration, revision: state.revision, serverTime: Date.now() }, { headers: publicHeaders });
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
    await env.DB.prepare(`
      UPDATE tracker_state SET samples = ?, started_at = ?, sampled_at = ?, received_at = ?
      WHERE id = 1 AND (sampled_at IS NULL OR sampled_at < ?)
    `).bind(JSON.stringify(samples), startedAt, sampledAt, receivedAt, sampledAt).run();
    return new Response(null, { status: 204 });
  } catch {
    return new Response('Upload unavailable', { status: 503 });
  }
}

async function calibrate(request, env) {
  const headers = {
    ...publicHeaders,
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '600',
  };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (!['GET', 'PUT'].includes(request.method)) {
    return new Response(null, { status: 405, headers: { ...headers, Allow: 'GET, PUT, OPTIONS' } });
  }
  const token = env.CALIBRATION_TOKEN;
  const configured = calibrationPassphrase.test(token ?? '') && token !== env.DEVICE_TOKEN;
  const denied = authorize(request, configured ? token : null);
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
      UPDATE tracker_state SET offset = ?, factor = ?, revision = revision + 1
      WHERE id = 1 AND revision = ? RETURNING revision
    `).bind(calibration.offset, calibration.factor, revision).first();
    if (!saved) return new Response('Calibration changed in another session', { status: 409, headers });
    return Response.json({ calibration: { offset: calibration.offset, factor: calibration.factor }, revision: saved.revision }, { headers });
  } catch {
    return new Response('Calibration unavailable', { status: 503, headers });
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
    return new Response(null, { status: 404 });
  },
};
