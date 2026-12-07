import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { authorizeOperator, loadLatest, saveCalibration } from '../web/cloud.mjs';
import worker from './worker.mjs';

const origin = 'https://weight-tracker.example';
const deviceToken = 'a'.repeat(64);
const operatorToken = 'sample-calibration-phrase';

function fixture(t, calibrationToken = operatorToken) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  for (const name of ['0001_latest_reading', '0002_remote_calibration']) {
    sqlite.exec(readFileSync(new URL(`./migrations/${name}.sql`, import.meta.url), 'utf8'));
  }
  const env = {
    DEVICE_TOKEN: deviceToken,
    CALIBRATION_TOKEN: calibrationToken,
    DB: {
      prepare(sql) {
        const statement = sqlite.prepare(sql);
        return {
          first: async () => statement.get() ?? null,
          bind: (...values) => ({
            first: async () => statement.get(...values) ?? null,
            run: async () => statement.run(...values),
          }),
        };
      },
    },
  };
  const call = (path, init) => worker.fetch(new Request(new URL(path, origin), init), env);
  t.mock.method(globalThis, 'fetch', call);
  const upload = (raw, options = {}) => {
    const { sampledAt = Date.now(), token = deviceToken, count = 20 } = options;
    return call('/api/readings', {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: JSON.stringify({ samples: Array(count).fill(raw), startedAt: sampledAt - 3800, sampledAt }),
    });
  };
  return { call, upload, sqlite };
}

test('previous 64-character calibration tokens can still unlock the updated Worker', async t => {
  const legacyToken = 'b'.repeat(64);
  fixture(t, legacyToken);
  await authorizeOperator(origin, legacyToken);
});

test('public reads, device upload, and revision-checked calibration use separate credentials', async t => {
  const { call, upload, sqlite } = fixture(t);
  assert.equal((await loadLatest(origin)).reading, null);
  sqlite.prepare('INSERT INTO latest_reading VALUES (1, ?, ?)').run(42, Date.now());
  assert.equal((await loadLatest(origin)).reading.grams, 42);

  assert.equal((await upload(100000, { token: '' })).status, 401);
  assert.equal((await upload(100000, { token: operatorToken })).status, 401);
  assert.equal((await upload(100000, { count: 19 })).status, 400);
  assert.equal((await upload(100000, { sampledAt: Date.now() - 40000 })).status, 400);
  assert.equal((await upload(125000)).status, 204);
  assert.equal((await upload(100000, { sampledAt: Date.now() - 5000 })).status, 204);
  const initial = await loadLatest(origin);
  assert.equal(initial.reading.averaged, 125000);
  assert.equal(initial.reading.grams, null);
  assert.equal((await call('/api/latest')).headers.get('Access-Control-Allow-Origin'), '*');

  const preflight = await call('/api/calibration', { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /Authorization/);
  await assert.rejects(authorizeOperator(origin, deviceToken), /token is incorrect/);
  await authorizeOperator(origin, operatorToken);
  const calibration = { offset: 100000, factor: 100 };
  await assert.rejects(saveCalibration(origin, deviceToken, calibration, 0), /token has changed/);
  assert.equal((await saveCalibration(origin, operatorToken, calibration, 0)).revision, 1);
  assert.equal((await loadLatest(origin)).reading.grams, 250);
  await assert.rejects(saveCalibration(origin, operatorToken, calibration, 0), /another session/);
  await saveCalibration(origin, operatorToken, { offset: 125000, factor: 100 }, 1);
  const tared = await loadLatest(origin);
  assert.equal(tared.reading.grams, 0);
  assert.equal(tared.revision, 2);
});

test('the online dashboard waits for post-click samples, saves calibration, tares, and cancels', async t => {
  const { upload } = fixture(t);
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const elements = new Map([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, {
    value: '', hidden: false, disabled: false, textContent: '', handlers: {},
    classList: { toggle() {} },
    removeAttribute(name) { delete this[name]; },
    addEventListener(name, callback) { this.handlers[name] = callback; },
  }]));
  const el = id => elements.get(id);
  const click = id => el(id).handlers.click();
  const flush = () => new Promise(resolve => setImmediate(resolve));
  let clock = Date.now();
  let tick;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(globalThis, 'setInterval', fn => { tick = fn; });
  const priorDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { getElementById: el, querySelector: () => ({}), hidden: false },
  });
  t.after(() => {
    if (priorDocument) Object.defineProperty(globalThis, 'document', priorDocument);
    else delete globalThis.document;
  });
  const configUrl = new URL('../web/cloud-config.mjs', import.meta.url).href;
  const hook = registerHooks({
    load(url, context, next) {
      if (url !== configUrl) return next(url, context);
      return { format: 'module', source: `export const API_ORIGIN = ${JSON.stringify(origin)};`, shortCircuit: true };
    },
  });
  t.after(() => hook.deregister());

  await upload(100000);
  await import('../web/app.mjs');
  await flush();
  assert.equal(el('source').value, 'cloud');
  assert.equal(el('status').textContent, 'Calibration required');
  assert.equal(el('raw').textContent, '100,000');
  assert.ok(el('capture-empty').disabled);

  el('operator-token').value = operatorToken;
  await el('operator-form').handlers.submit({ preventDefault() {} });
  assert.equal(el('operator-token').value, '');
  click('capture-empty');
  await flush();
  clock += 2000;
  await upload(100000);
  tick(); await flush();
  assert.equal(el('capture-progress').hidden, false);
  assert.ok(el('calibrate').disabled);
  clock += 4000;
  await upload(100000);
  tick(); await flush();
  assert.equal(el('capture-progress').hidden, true);

  el('known-weight').value = '500';
  click('calibrate'); await flush();
  clock += 6000;
  await upload(150000);
  tick(); await flush();
  assert.equal(el('weight-value').textContent, '0.50');
  assert.deepEqual((await loadLatest(origin)).calibration, { offset: 100000, factor: 100 });

  click('tare'); await flush();
  clock += 6000;
  await upload(102000);
  tick(); await flush();
  assert.equal(el('weight-value').textContent, '0.00');
  assert.equal((await loadLatest(origin)).revision, 2);

  click('restart');
  click('capture-empty'); await flush();
  click('cancel');
  clock += 6000;
  await upload(102000);
  tick(); await flush();
  assert.equal(el('capture-progress').hidden, true);
  assert.equal((await loadLatest(origin)).revision, 2);
  clock += 50000;
  tick(); await flush();
  assert.equal(el('status').textContent, 'Stale');
  assert.equal(el('weight-value').textContent, '0.00');
});
