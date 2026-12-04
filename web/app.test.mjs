import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('dashboard connects, calibrates real frames, isolates simulation and cancels stale/disconnected captures', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const elements = new Map([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, {
    value: '', textContent: '', disabled: false, hidden: false,
    classList: { toggle() {} }, handlers: {},
    addEventListener(name, callback) { this.handlers[name] = callback; },
  }]));
  const el = id => elements.get(id);
  const act = (id, event = 'click') => el(id).handlers[event]({ preventDefault() {} });
  const stored = new Map([['weight-tracker-calibration-v1', JSON.stringify({ offset: 100000, factor: 100 })]]);
  const originals = new Map(['document', 'localStorage', 'navigator', 'setInterval'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const originalNow = Date.now;
  let tick, clock = 10000, controller;
  Date.now = () => clock;
  const port = {
    readable: new ReadableStream({ start(value) { controller = value; } }),
    async open() {}, async close() {},
  };
  const globals = {
    document: { getElementById: el, querySelector: () => ({ hidden: false }) },
    localStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
    navigator: { serial: { async requestPort() { return port; } } },
    setInterval: callback => { tick = callback; },
  };
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const send = async (raw, n = 1) => {
    controller.enqueue(new TextEncoder().encode((JSON.stringify({ type: 'reading', raw }) + '\n').repeat(n)));
    await new Promise(resolve => setImmediate(resolve));
  };
  try {
    await import('./app.mjs');
    tick(); assert.equal(el('raw').textContent, '—'); assert.ok(el('capture-empty').disabled);
    assert.equal(el('status').textContent, 'Calibration required'); // no demo calibration on hardware
    await act('connect'); await send(200000);
    act('capture-empty'); await send(200000, 20);
    el('known-weight').value = '500'; act('calibrate'); await send(250000, 20);
    assert.equal(el('weight-value').textContent, '0.50');
    assert.deepEqual(JSON.parse(stored.get('weight-tracker-hardware-calibration-v1')), { offset: 200000, factor: 100 });
    act('restart'); act('capture-empty'); await send(200000, 5);
    clock += 2001; tick();
    assert.equal(el('raw').textContent, '—'); assert.ok(el('capture-progress').hidden);
    assert.equal(el('status').textContent, 'Calibrated');
    await send(225000, 5); assert.equal(el('weight-value').textContent, '0.25');
    controller.enqueue(new TextEncoder().encode('{"type":"error","message":"HX711 not ready"}\n'));
    await new Promise(resolve => setImmediate(resolve));
    tick(); assert.equal(el('weight-value').textContent, '—');
    assert.equal(el('connection-status').textContent, 'HX711 not ready');
    await send(225060, 5); assert.equal(el('weight-value').textContent, '0.25');
    act('restart'); act('capture-empty'); await send(200000, 2);
    await act('disconnect'); assert.equal(el('weight-value').textContent, '—');
    assert.ok(el('capture-progress').hidden); assert.ok(!el('source').disabled);
    el('source').value = 'simulation'; act('source', 'change'); tick();
    assert.equal(el('factor').textContent, '100.0000');
    assert.ok(!el('capture-empty').disabled || !el('tare').disabled);
    el('source').value = 'hardware'; act('source', 'change'); tick();
    assert.equal(el('raw').textContent, '—'); assert.equal(el('offset').textContent, '200,000');
  } finally {
    Date.now = originalNow;
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
