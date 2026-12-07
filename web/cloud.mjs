import { CAPTURE_SAMPLES, validCalibration } from './sensor.mjs';

export const CLOUD_POLL_MS = 15000;
export const CAPTURE_POLL_MS = 2000;
export const CAPTURE_TIMEOUT_MS = 35000;
export const CLOUD_STALE_MS = 45000;

const validTime = value => Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;

function request(origin, path, options) {
  return fetch(new URL(path, origin), {
    ...options,
    credentials: 'omit',
    signal: AbortSignal.timeout(8000),
  });
}

export async function loadLatest(origin) {
  const response = await request(origin, '/api/latest');
  if (!response.ok) throw new Error(`Reading request failed (${response.status}).`);

  const state = await response.json();
  const { reading, calibration, inventory, revision, serverTime } = state;
  if (!validTime(serverTime) || !Number.isSafeInteger(revision) || revision < 0 ||
      (calibration !== null && !validCalibration(calibration))) {
    throw new Error('The server returned invalid scale state.');
  }
  if (inventory !== undefined &&
      (!inventory || !Number.isSafeInteger(inventory.revision) || inventory.revision < 0 ||
       (inventory.boxCount !== null &&
        (!Number.isSafeInteger(inventory.boxCount) || inventory.boxCount < 0 ||
         !Number.isFinite(inventory.boxWeightGrams) || inventory.boxWeightGrams <= 0 ||
         !Number.isFinite(inventory.toleranceGrams) || inventory.toleranceGrams <= 0 ||
         inventory.toleranceGrams >= inventory.boxWeightGrams / 2)))) {
    throw new Error('The server returned invalid box inventory.');
  }
  if (reading === null) return state;
  if (!validTime(reading?.receivedAt) || (reading.grams !== null && !Number.isFinite(reading.grams)) ||
      (reading.samples !== undefined && (!Array.isArray(reading.samples) || reading.samples.length !== CAPTURE_SAMPLES ||
        !reading.samples.every(Number.isInteger) || !Number.isFinite(reading.averaged) ||
        !validTime(reading.startedAt) || !validTime(reading.sampledAt) || reading.startedAt > reading.sampledAt))) {
    throw new Error('The server returned an invalid reading.');
  }
  return state;
}

export async function authorizeOperator(origin, token) {
  const response = await request(origin, '/api/calibration', { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 401) throw new Error('The calibration token is incorrect.');
  if (response.status !== 204) throw new Error('Remote calibration is unavailable.');
}

export async function saveCalibration(origin, token, calibration, revision) {
  const response = await request(origin, '/api/calibration', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ calibration, revision }),
  });
  if (response.status === 409) throw new Error('Calibration changed in another session. Start the capture again.');
  if (response.status === 401) throw new Error('The calibration token has changed. Reopen the dashboard to unlock it again.');
  if (!response.ok) throw new Error('The scale could not confirm the save. Wait for the dashboard to refresh before retrying.');
  return response.json();
}

export async function saveInventory(origin, token, settings) {
  const response = await request(origin, '/api/inventory', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  });
  if (response.status === 401) throw new Error('The calibration token has changed. Reopen the dashboard to unlock it again.');
  if ([400, 409, 422].includes(response.status)) throw new Error(await response.text());
  if (!response.ok) throw new Error('The scale could not confirm the inventory save. Wait for the dashboard to refresh before retrying.');
  return response.json();
}
