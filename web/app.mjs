import { average, Calibration, SimulatedSensor, toGrams } from './sensor.mjs';
import { SerialSensor } from './serial.mjs';

const $ = id => document.getElementById(id);
let source = 'hardware';
let connecting = false;
let connected = false;
let lastReadingAt = 0;
let wasLive = false;
const STALE_MS = 2000;
let storageWarning = '';
const storageKey = () => source === 'simulation' ? 'weight-tracker-calibration-v1' : 'weight-tracker-hardware-calibration-v1';
function restore() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(storageKey())); }
  catch { storageWarning = 'Browser storage is unavailable. Calibration will last for this session.'; }
  return new Calibration(saved);
}
let calibration = restore();
const sessionCalibrations = new Map();
const sensor = new SimulatedSensor();
const readings = [];
const count = value => value.toLocaleString('en-US', { maximumFractionDigits: 1 });
const live = () => readings.length > 0 && (source === 'simulation' || (connected && Date.now() - lastReadingAt < STALE_MS));
const connectionMessage = message => { $('connection-status').textContent = message; };
const serial = new SerialSensor(receive, message => loseReadings(message), message => {
  connected = false;
  loseReadings(message);
  render();
});

function loseReadings(message) {
  readings.length = 0;
  lastReadingAt = 0;
  wasLive = false;
  if (calibration.capture || calibration.step === 'loaded') {
    calibration.cancel();
    feedback('Capture canceled because sensor readings stopped. Previous calibration was preserved.', true);
  }
  connectionMessage(message);
}

function feedback(message, error = false) {
  $('feedback').textContent = message;
  $('feedback').classList.toggle('error', error);
}
function persist() {
  try { localStorage.setItem(storageKey(), JSON.stringify(calibration.current)); }
  catch { storageWarning = 'Browser storage is unavailable. Calibration will last for this session.'; }
}
function render() {
  const busy = Boolean(calibration.capture);
  const calibrated = Boolean(calibration.current);
  const done = calibration.step === 'done';
  const receiving = live();
  const simulation = source === 'simulation';
  $('status').textContent = calibrated ? 'Calibrated' : 'Calibration required';
  $('status').classList.toggle('ready', calibrated);
  $('grams').textContent = calibrated && receiving ? toGrams(average(readings), calibration.current).toFixed(1) : '—';
  $('weight-note').textContent = !receiving ? 'Waiting for fresh sensor readings.' : calibrated ? 'Combined weight across your four load cells.' : 'Complete calibration to see total grams.';
  $('raw').textContent = receiving ? count(readings.at(-1)) : '—';
  $('averaged').textContent = receiving ? count(average(readings)) : '—';
  $('offset').textContent = calibrated ? count(calibration.current.offset) : '—';
  $('factor').textContent = calibrated ? calibration.current.factor.toFixed(4) : '—';
  $('capture-empty').disabled = busy || !receiving || calibration.step !== 'empty';
  $('calibrate').disabled = busy || !receiving || calibration.step !== 'loaded';
  $('known-weight').disabled = busy || calibration.step !== 'loaded';
  $('tare').disabled = busy || !receiving || !calibrated || !done;
  $('restart').hidden = !done;
  $('cancel').hidden = done && !busy;
  $('restart').disabled = busy;
  $('capture-progress').hidden = !busy;
  if (busy) {
    $('progress').value = calibration.capture.samples.length;
    $('progress-label').textContent = `Collecting samples · ${calibration.capture.samples.length} / 20`;
  }
  for (const id of ['simulated-load', 'apply-load', 'empty-load']) $(id).disabled = busy;
  $('source').disabled = connecting || connected || busy;
  $('connect').hidden = simulation || connected;
  $('connect').disabled = connecting;
  $('connect').textContent = connecting ? 'Connecting…' : 'Connect ESP32';
  $('disconnect').hidden = simulation || !connected;
  $('disconnect').disabled = connecting;
  $('source-badge').textContent = simulation ? 'SIMULATED HX711' : 'USB HX711';
  $('signal-text').textContent = receiving ? simulation ? 'Receiving simulated readings' : 'Receiving HX711 readings' : 'Waiting for ESP32';
  $('signal-dot').classList.toggle('offline', !receiving);
  $('source-footer').textContent = simulation ? '● Simulation mode · No ESP32 connected' : connected ? '● USB mode · ESP32 connected' : '● USB mode · Waiting for ESP32';
  $('simulation-hint').hidden = !simulation;
  $('device-key-note').hidden = simulation;
  document.querySelector('.simulator-card').hidden = !simulation;
  $('empty-step').classList.toggle('inactive', calibration.step !== 'empty');
  $('loaded-step').classList.toggle('inactive', calibration.step !== 'loaded');
  $('empty-result').textContent = calibration.empty !== null ? `Empty reading captured: ${count(calibration.empty)} counts` : '';
}
function begin(kind) {
  try {
    if (!live()) throw new Error('Connect the sensor and wait for fresh readings before capturing.');
    calibration.begin(kind, Number($('known-weight').value));
    feedback('Keep the load unchanged while samples are collected.');
  } catch (error) { feedback(error.message, true); }
  render();
}
$('capture-empty').addEventListener('click', () => begin('empty'));
$('calibrate').addEventListener('click', () => begin('loaded'));
$('tare').addEventListener('click', () => begin('tare'));
$('restart').addEventListener('click', () => { calibration.restart(); $('known-weight').value = ''; feedback('Remove all objects, then capture the empty scale.'); render(); });
$('cancel').addEventListener('click', () => { calibration.cancel(); feedback(calibration.current ? 'Canceled. Your previous calibration is still active.' : 'Canceled. Start again with an empty scale.'); render(); });
function setLoad(value) {
  try {
    sensor.setLoad(value);
    $('applied-load').textContent = `${count(value)} g`;
    $('simulated-load').value = value;
    $('load-error').textContent = '';
  } catch (error) { $('load-error').textContent = error.message; }
}
$('load-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!calibration.capture) setLoad($('simulated-load').value.trim() === '' ? NaN : Number($('simulated-load').value));
});
$('empty-load').addEventListener('click', () => setLoad(0));
$('source').addEventListener('change', () => {
  sessionCalibrations.set(source, calibration.current);
  source = $('source').value;
  calibration = sessionCalibrations.has(source) ? new Calibration(sessionCalibrations.get(source)) : restore();
  readings.length = 0;
  lastReadingAt = 0;
  wasLive = false;
  $('known-weight').value = '';
  feedback(calibration.current ? 'Saved calibration restored for this source.' : 'Start with an empty scale.');
  connectionMessage(source === 'simulation' ? 'Simulation is running. No hardware required.' : 'Connect your ESP32 to start receiving readings.');
  render();
});
$('connect').addEventListener('click', async () => {
  connecting = true;
  render();
  try {
    await serial.connect();
    connected = Boolean(serial.port);
    // Do not overwrite a readLoop error if it has already disconnected.
    if (connected) connectionMessage('USB opened. Waiting for HX711 data. If nothing arrives, press RESET on the ESP32.');
  } catch (error) {
    connectionMessage(error.name === 'NotFoundError' ? 'No device selected. Click Connect ESP32 to try again.' : `Could not connect: ${error.message} Close any serial monitor and try again.`);
  } finally { connecting = false; render(); }
});
$('disconnect').addEventListener('click', async () => {
  connecting = true;
  connected = false;
  loseReadings('Disconnecting…');
  render();
  try { await serial.disconnect(); }
  finally { connecting = false; render(); }
});
function receive(raw) {
  const now = Date.now();
  // A delayed/resumed tab must never combine samples across an interrupted capture.
  if (source === 'hardware' && lastReadingAt && now - lastReadingAt >= STALE_MS) loseReadings('Readings resumed after a gap.');
  lastReadingAt = now;
  wasLive = true;
  readings.push(raw);
  if (readings.length > 5) readings.shift();
  if (source === 'hardware') connectionMessage('Receiving live HX711 counts over USB. Let the load settle before capturing.');
  try {
    const result = calibration.sample(raw);
    if (result === 'empty') feedback('Empty scale captured. Now place your known weight on the scale.');
    if (result === 'calibrated' || result === 'tare') {
      persist();
      feedback(`${result === 'tare' ? 'Scale zeroed.' : 'Calibration complete. Your scale is ready.'}${storageWarning ? ` ${storageWarning}` : ''}`);
    }
  } catch (error) { feedback(error.message, true); }
  render();
}
setInterval(() => {
  if (source === 'simulation') receive(sensor.read());
  else {
    if (wasLive && !live()) loseReadings('No fresh HX711 readings for 2 seconds. Check USB and HX711 wiring.');
    render();
  }
}, 200);
if (storageWarning) feedback(storageWarning);
else if (calibration.current) feedback('Hardware calibration restored. Check zero after connecting; recalibrate if this is a different scale.');
if (!navigator.serial) connectionMessage('USB serial is unavailable in this browser. Open this localhost page in desktop Chrome or Edge, or choose Simulation.');
render();
