import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadingParser, SerialSensor } from './serial.mjs';

test('frames partial/coalesced lines and ignores boot logs or unrelated JSON', () => {
  const readings = [], errors = [];
  const parser = new ReadingParser(raw => readings.push(raw), message => errors.push(message));
  parser.push('ESP-ROM boot\r\nnull\n{"type":"hello","protocol":1}\n{"type":"reading","ra');
  parser.push('w":-123}\r\n{"type":"reading","raw":456}\n');
  assert.deepEqual(readings, [-123, 456]); assert.deepEqual(errors, []);
});
test('rejects nonnumeric, fractional and saturated ADC readings; surfaces device errors', () => {
  const readings = [], errors = [];
  const parser = new ReadingParser(raw => readings.push(raw), message => errors.push(message));
  for (const raw of ['123', null, 0.5, -8388608, 8388607, 99999999]) parser.push(JSON.stringify({ type: 'reading', raw }) + '\n');
  parser.push('{"type":"error","message":"HX711 not ready"}\n');
  assert.equal(readings.length, 0); assert.equal(errors.length, 7);
  assert.equal(errors.at(-1), 'HX711 not ready');
});
test('recovers after an oversized line without unbounded buffering', () => {
  const readings = [];
  const parser = new ReadingParser(raw => readings.push(raw), () => {});
  parser.push('x'.repeat(10000)); assert.equal(parser.pending.length, 0);
  parser.push('\n{"type":"reading","raw":1234}\n'); assert.deepEqual(readings, [1234]);
});
test('USB stream decodes, cancels and closes with released locks', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let controller, opened, closed = false;
  const port = {
    readable: new ReadableStream({ start(value) { controller = value; } }),
    async open(options) { opened = options; },
    async close() { assert.equal(this.readable.locked, false); closed = true; },
  };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { serial: { async requestPort() { return port; } } } });
  try {
    const readings = [], messages = [];
    const sensor = new SerialSensor(raw => readings.push(raw), assert.fail, message => messages.push(message));
    await sensor.connect();
    assert.equal(opened.baudRate, 115200);
    controller.enqueue(new TextEncoder().encode('{"type":"reading","raw":123}\n'));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(readings, [123]);
    await sensor.disconnect();
    assert.equal(sensor.port, null); assert.ok(closed); assert.equal(messages.length, 1);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'navigator', previous);
    else delete globalThis.navigator;
  }
});
