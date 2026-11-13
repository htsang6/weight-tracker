import test from 'node:test';
import assert from 'node:assert/strict';
import { average, Calibration, SimulatedSensor, toGrams } from './sensor.mjs';

function feed(calibration, raw, n = 20) {
  let result;
  for (let i = 0; i < n; i++) result = calibration.sample(raw);
  return result;
}
function calibrated() {
  const c = new Calibration();
  c.begin('empty'); feed(c, 100000);
  c.begin('loaded', 500); feed(c, 150000);
  return c;
}
test('fresh captures require 20 samples and calibrate total grams', () => {
  const c = new Calibration();
  c.begin('empty'); feed(c, 100000, 19);
  assert.equal(c.step, 'empty'); assert.equal(c.capture.samples.length, 19);
  assert.equal(c.sample(100000), 'empty');
  c.begin('loaded', 500); assert.equal(feed(c, 150000), 'calibrated');
  assert.deepEqual(c.current, { offset: 100000, factor: 100 });
  for (const grams of [0, 250, 500, 1000]) assert.equal(toGrams(100000 + grams * 100, c.current), grams);
  assert.equal(average([1, 2, 3, 4, 5]), 3);
});
test('simulated sensor response is independent of calibration, with bounded noise', () => {
  const sensor = new SimulatedSensor(() => 0);
  assert.equal(sensor.read(), 99992);
  sensor.setLoad(500); assert.equal(sensor.read(), 149992);
  for (const grams of [-1, NaN, Infinity, 10001]) assert.throws(() => sensor.setLoad(grams));
  for (let i = 0; i < 100; i++) {
    const sensor = new SimulatedSensor(); sensor.setLoad(250);
    assert.ok(Math.abs(toGrams(sensor.read(), calibrated().current) - 250) <= 0.081);
  }
});
test('invalid known weights, overlapping capture, and missing empty capture are rejected', () => {
  const c = new Calibration();
  for (const weight of [0, -1, NaN, Infinity]) assert.throws(() => c.begin('loaded', weight));
  assert.throws(() => c.begin('loaded', 500));
  assert.throws(() => c.begin('tare'));
  c.begin('empty'); assert.throws(() => c.begin('empty'));
});
test('failed and canceled recalibration preserve previous calibration', () => {
  const c = calibrated(); const previous = c.current;
  c.restart(); c.begin('empty'); feed(c, 100000);
  c.begin('loaded', 500); assert.throws(() => feed(c, 100010), /No clear weight change/);
  assert.equal(c.current, previous); assert.equal(c.capture, null); assert.equal(c.step, 'loaded');
  c.begin('loaded', 500); feed(c, 150000, 10); c.cancel();
  assert.equal(c.current, previous); assert.equal(c.step, 'done');
  feed(c, 150000); assert.equal(c.current, previous);
});
test('tare preserves factor, persistence restores calibration, negative readings stay visible', () => {
  const c = calibrated(); c.begin('tare'); feed(c, 100005);
  assert.deepEqual(c.current, { offset: 100005, factor: 100 });
  assert.equal(toGrams(100000, c.current), -0.05);
  const restored = new Calibration(JSON.parse(JSON.stringify(c.current)));
  assert.equal(restored.step, 'done'); assert.deepEqual(restored.current, c.current);
  for (const saved of [null, {}, { offset: 0, factor: 0 }, { offset: Infinity, factor: 10 }]) assert.equal(new Calibration(saved).current, null);
});
test('negative sensor sensitivity calibrates correctly', () => {
  const c = new Calibration(); c.begin('empty'); feed(c, 100000);
  c.begin('loaded', 500); feed(c, 50000);
  assert.equal(c.current.factor, -100); assert.equal(toGrams(75000, c.current), 250);
});
test('a noisy capture cannot calibrate an indistinguishable load', () => {
  const c = new Calibration(); c.begin('empty');
  for (let i = 0; i < 20; i++) c.sample(100000 + (i % 2 ? 1000 : -1000));
  c.begin('loaded', 500);
  assert.throws(() => {
    for (let i = 0; i < 20; i++) c.sample(100100 + (i % 2 ? 1000 : -1000));
  }, /No clear weight change/);
  assert.equal(c.current, null);
});
