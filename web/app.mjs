import { average, Calibration, CAPTURE_SAMPLES, SimulatedSensor, toGrams } from './sensor.mjs';
import { SerialSensor } from './serial.mjs';
import { API_ORIGIN } from './cloud-config.mjs';
import {
  authorizeOperator, CAPTURE_POLL_MS, CAPTURE_TIMEOUT_MS, CLOUD_POLL_MS,
  CLOUD_STALE_MS, loadLatest, saveCalibration, saveInventory,
} from './cloud.mjs';

const $ = id => document.getElementById(id);
let source = API_ORIGIN ? 'cloud' : 'hardware';
$('cloud-option').hidden = !API_ORIGIN;
$('source').value = source;
let connecting = false;
let connected = false;
let lastReadingAt = 0;
let wasLive = false;
let cloudState = null;
let cloudCheckedAt = 0;
let cloudError = false;
let cloudPending = false;
let nextCloudPoll = 0;
let operatorToken = '';
let operatorChecking = false;
let remoteCapture = null;
let savingCalibration = false;
let savingInventory = false;
let inventoryFormRevision;
const STALE_MS = 2000;
let storageWarning = '';
const storageKey = () => source === 'simulation' ? 'weight-tracker-calibration-v1' : 'weight-tracker-hardware-calibration-v1';
function restore() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(storageKey())); }
  catch { storageWarning = 'Browser storage is unavailable. Calibration will last for this session.'; }
  return new Calibration(saved);
}
let calibration = source === 'cloud' ? new Calibration() : restore();
const sessionCalibrations = new Map();
const sensor = new SimulatedSensor();
const readings = [];
const count = value => value.toLocaleString('en-US', { maximumFractionDigits: 1 });
const formatKilograms = grams => Number.isFinite(grams) ? (grams / 1000).toFixed(2) : '—';
const cloudFresh = () => cloudState?.reading &&
  cloudState.serverTime - (cloudState.reading.sampledAt ?? cloudState.reading.receivedAt) +
  (performance.now() - cloudCheckedAt) < CLOUD_STALE_MS;
const live = () => source === 'cloud' ? Boolean(!cloudError && cloudFresh() && cloudState.reading.samples) :
  readings.length > 0 && (source === 'simulation' || (connected && Date.now() - lastReadingAt < STALE_MS));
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

function renderCloud() {
  const reading = cloudState?.reading;
  const saved = cloudState?.calibration;
  const fresh = cloudFresh();
  const grams = reading?.samples && saved ? toGrams(reading.averaged, saved) : reading?.grams;
  const status = cloudError ? 'Connection interrupted' : !reading ? 'Waiting for reading' :
    !fresh ? 'Stale' : Number.isFinite(grams) ? 'Live' : 'Calibration required';
  $('status').textContent = status;
  $('status').classList.toggle('ready', status === 'Live');
  $('weight-value').textContent = formatKilograms(grams);
  $('weight-note').textContent = reading ?
    `Last received ${new Date(reading.receivedAt).toLocaleString()}` : 'Waiting for the first ESP32 upload.';
  $('raw').textContent = reading?.samples ? count(reading.samples.at(-1)) : '—';
  $('averaged').textContent = reading?.samples ? count(reading.averaged) : '—';
  $('signal-text').textContent = fresh && !cloudError ? 'Receiving HX711 readings' : status;
  $('signal-dot').classList.toggle('offline', !fresh || cloudError);
  $('source-footer').textContent = '● Online mode';
  connectionMessage(cloudError ? 'Could not reach the readings API. Retrying automatically.' :
    reading && !fresh ? 'The ESP32 has stopped sending fresh readings.' : 'Reading from the online scale.');
}

function renderInventory(online, locked, busy) {
  $('inventory-card').hidden = !online;
  const inventory = cloudState?.inventory;
  const configured = Number.isSafeInteger(inventory?.boxCount);
  const editable = online && !locked && Boolean(inventory && cloudState.calibration);
  $('inventory-form').hidden = !editable;
  if (!online) return;

  const display = configured ? count(inventory.boxCount) : '—';
  if ($('box-value').textContent !== display) $('box-value').textContent = display;
  $('inventory-note').textContent = configured ?
    (cloudError || !cloudFresh() ? 'Last saved count · live readings unavailable' : 'Count updates after the load settles.') :
    !cloudState ? 'Waiting for the online tracker.' :
    !inventory ? 'The online tracker needs an update to count boxes.' :
    locked ? 'Unlock scale settings below to set up box tracking.' :
    !cloudState.calibration ? 'Calibrate the online scale to start tracking boxes.' :
    'Enter your box weight, tolerance, and current count to start tracking.';

  if (editable && inventory.revision !== inventoryFormRevision) {
    inventoryFormRevision = inventory.revision;
    $('box-weight').value = inventory.boxWeightGrams ?? '';
    $('box-tolerance').value = inventory.toleranceGrams ?? '';
    $('box-count').value = '';
  }
  $('box-count').required = !configured;
  $('box-count').placeholder = configured ? 'Optional correction' : 'e.g. 0';
  for (const id of ['box-weight', 'box-tolerance', 'box-count', 'save-inventory']) {
    $(id).disabled = !editable || busy || cloudError;
  }
}

function cancelRemoteCapture(message) {
  if (!remoteCapture && calibration.step !== 'loaded') return;
  remoteCapture = null;
  calibration.cancel();
  feedback(message, true);
}

async function processRemoteCapture(capture, state) {
  if (!capture || capture !== remoteCapture) return;
  if (Date.now() >= capture.deadline || !cloudFresh()) {
    cancelRemoteCapture('Capture canceled because fresh samples did not arrive.');
    return;
  }
  if (capture.since === null) {
    capture.since = state.serverTime + 500;
    return;
  }
  if (!state.reading?.samples || state.reading.startedAt < capture.since) return;

  remoteCapture = null;
  try {
    let result;
    for (const sample of state.reading.samples) result = calibration.sample(sample);
    if (result === 'empty') {
      feedback('Empty scale captured. Now place your known weight on the scale.');
      return;
    }
    savingCalibration = true;
    feedback('Saving calibration for the online scale…');
    render();
    const saved = await saveCalibration(API_ORIGIN, operatorToken, calibration.current, state.revision);
    cloudState = { ...cloudState, ...saved };
    feedback(result === 'tare' ? 'Online scale zeroed.' : 'Online calibration saved.');
  } catch (error) {
    if (savingCalibration) calibration = new Calibration(cloudState.calibration);
    feedback(error.message, true);
  } finally {
    savingCalibration = false;
    nextCloudPoll = 0;
  }
}

async function pollCloud() {
  if (document.hidden || cloudPending || savingInventory || Date.now() < nextCloudPoll) return;
  const capture = remoteCapture;
  nextCloudPoll = Date.now() + (capture ? CAPTURE_POLL_MS : CLOUD_POLL_MS);
  cloudPending = true;
  try {
    const state = await loadLatest(API_ORIGIN);
    const revisionChanged = state.revision !== cloudState?.revision;
    if (state.inventory && cloudState?.inventory?.revision > state.inventory.revision) {
      state.inventory = cloudState.inventory;
    }
    cloudState = state;
    cloudCheckedAt = performance.now();
    cloudError = false;
    if (source === 'cloud') {
      if (revisionChanged) {
        cancelRemoteCapture('Calibration changed in another session. Start the capture again.');
        calibration = new Calibration(state.calibration);
      }
      if (!cloudFresh()) cancelRemoteCapture('Capture canceled because the ESP32 stopped sending fresh readings.');
      await processRemoteCapture(capture, state);
    }
  } catch {
    cloudError = true;
    if (source === 'cloud') cancelRemoteCapture('Capture canceled because the readings API could not be reached.');
  } finally {
    cloudPending = false;
    if (source === 'cloud') render();
  }
}

function render() {
  const online = source === 'cloud';
  const simulation = source === 'simulation';
  const locked = online && !operatorToken;
  $('usb-help').hidden = source !== 'hardware';
  $('device-key-note').hidden = source !== 'hardware';
  $('weight-actions').hidden = locked;
  $('operator-form').hidden = !locked;
  $('operator-unlock').disabled = operatorChecking;
  $('calibration-controls').hidden = locked;
  $('calibration-footer').textContent = online ? 'Online calibration is shared by all viewers.' : 'Calibration is saved in this browser.';
  $('usb-sample-rate').textContent = online ? 'Uploads every 10 s' : '5 Hz target';
  document.querySelector('.simulator-card').hidden = !simulation;
  $('source-badge').textContent = online ? 'ONLINE ESP32' : simulation ? 'SIMULATED HX711' : 'USB HX711';
  const busy = Boolean(calibration.capture || savingCalibration || savingInventory || operatorChecking);
  $('weight-card').classList.toggle('online', online);
  renderInventory(online, locked, busy);
  const saved = online ? cloudState?.calibration : calibration.current;
  const calibrated = Boolean(saved);
  const done = calibration.step === 'done';
  const receiving = live();
  if (online) {
    renderCloud();
  } else {
    $('status').textContent = calibrated ? 'Calibrated' : 'Calibration required';
    $('status').classList.toggle('ready', calibrated);
    $('weight-value').textContent = calibrated && receiving ? formatKilograms(toGrams(average(readings), saved)) : '—';
    $('weight-note').textContent = !receiving ? 'Waiting for fresh sensor readings.' : calibrated ? 'Combined weight across your four load cells.' : 'Complete calibration to see total grams.';
    $('raw').textContent = receiving ? count(readings.at(-1)) : '—';
    $('averaged').textContent = receiving ? count(average(readings)) : '—';
    $('signal-text').textContent = receiving ? simulation ? 'Receiving simulated readings' : 'Receiving HX711 readings' : 'Waiting for ESP32';
    $('signal-dot').classList.toggle('offline', !receiving);
    $('source-footer').textContent = simulation ? '● Simulation mode · No ESP32 connected' : connected ? '● USB mode · ESP32 connected' : '● USB mode · Waiting for ESP32';
  }
  $('offset').textContent = calibrated ? count(saved.offset) : '—';
  $('factor').textContent = calibrated ? saved.factor.toFixed(4) : '—';
  $('capture-empty').disabled = locked || busy || !receiving || calibration.step !== 'empty';
  $('calibrate').disabled = locked || busy || !receiving || calibration.step !== 'loaded';
  $('known-weight').disabled = locked || busy || calibration.step !== 'loaded';
  $('tare').disabled = locked || busy || !receiving || !calibrated || !done;
  $('restart').hidden = !done;
  $('cancel').hidden = done && !calibration.capture;
  $('cancel').disabled = locked || savingCalibration;
  $('restart').disabled = locked || busy;
  $('capture-progress').hidden = !calibration.capture;
  if (calibration.capture) {
    if (online) {
      $('progress').removeAttribute('value');
      $('progress-label').textContent = 'Waiting for a new batch of samples from the ESP32…';
    } else {
      $('progress').value = calibration.capture.samples.length;
      $('progress-label').textContent = `Collecting samples · ${calibration.capture.samples.length} / ${CAPTURE_SAMPLES}`;
    }
  }
  for (const id of ['simulated-load', 'apply-load', 'empty-load']) $(id).disabled = busy;
  $('source').disabled = connecting || connected || busy;
  $('connect').hidden = online || simulation || connected;
  $('connect').disabled = connecting;
  $('connect').textContent = connecting ? 'Connecting…' : 'Connect ESP32';
  $('disconnect').hidden = online || simulation || !connected;
  $('disconnect').disabled = connecting;
  $('simulation-hint').hidden = !simulation;
  $('empty-step').classList.toggle('inactive', calibration.step !== 'empty');
  $('loaded-step').classList.toggle('inactive', calibration.step !== 'loaded');
  $('empty-result').textContent = calibration.empty !== null ? `Empty reading captured: ${count(calibration.empty)} counts` : '';
}
function begin(kind) {
  try {
    if (!live()) throw new Error('Connect the sensor and wait for fresh readings before capturing.');
    if (source === 'cloud' && (!operatorToken || savingCalibration)) throw new Error('Unlock online calibration before capturing.');
    calibration.begin(kind, Number($('known-weight').value));
    feedback('Keep the load unchanged while samples are collected.');
    if (source === 'cloud') {
      remoteCapture = { since: null, deadline: Date.now() + CAPTURE_TIMEOUT_MS };
      nextCloudPoll = 0;
      void pollCloud();
    }
  } catch (error) { feedback(error.message, true); }
  render();
}
$('capture-empty').addEventListener('click', () => begin('empty'));
$('calibrate').addEventListener('click', () => begin('loaded'));
$('tare').addEventListener('click', () => begin('tare'));
$('restart').addEventListener('click', () => { calibration.restart(); $('known-weight').value = ''; feedback('Remove all objects, then capture the empty scale.'); render(); });
$('cancel').addEventListener('click', () => {
  remoteCapture = null;
  calibration.cancel();
  feedback(calibration.current ? 'Canceled. Your previous calibration is still active.' : 'Canceled. Start again with an empty scale.');
  render();
});
$('operator-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (operatorChecking || source !== 'cloud') return;
  const token = $('operator-token').value.trim();
  $('operator-token').value = '';
  operatorChecking = true;
  render();
  try {
    await authorizeOperator(API_ORIGIN, token);
    operatorToken = token;
    feedback('Online scale settings unlocked for this tab.');
  } catch (error) {
    feedback(error.message, true);
  } finally {
    operatorChecking = false;
    render();
  }
});
$('inventory-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (source !== 'cloud' || $('save-inventory').disabled) return;
  const enteredCount = $('box-count').value.trim();
  const settings = {
    boxCount: enteredCount === '' ? null : Number(enteredCount),
    boxWeightGrams: Number($('box-weight').value),
    toleranceGrams: Number($('box-tolerance').value),
    revision: inventoryFormRevision,
  };
  savingInventory = true;
  $('inventory-feedback').textContent = 'Saving box settings…';
  render();
  try {
    const { inventory } = await saveInventory(API_ORIGIN, operatorToken, settings);
    cloudState = { ...cloudState, inventory };
    $('inventory-feedback').textContent = 'Box settings saved.';
  } catch (error) {
    $('inventory-feedback').textContent = error.message;
  } finally {
    savingInventory = false;
    nextCloudPoll = 0;
    render();
    void pollCloud();
  }
});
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
  if (source !== 'cloud') sessionCalibrations.set(source, calibration.current);
  source = $('source').value;
  calibration = source === 'cloud' ? new Calibration(cloudState?.calibration) :
    sessionCalibrations.has(source) ? new Calibration(sessionCalibrations.get(source)) : restore();
  readings.length = 0;
  lastReadingAt = 0;
  wasLive = false;
  $('known-weight').value = '';
  feedback(calibration.current ? 'Saved calibration restored for this source.' : 'Start with an empty scale.');
  connectionMessage(source === 'simulation' ? 'Simulation is running. No hardware required.' : 'Connect your ESP32 to start receiving readings.');
  render();
  if (source === 'cloud') void pollCloud();
  else if (source === 'hardware' && !navigator.serial) connectionMessage(usbUnavailable);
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
  if (source === 'cloud') {
    if (remoteCapture && Date.now() >= remoteCapture.deadline) {
      cancelRemoteCapture('Capture timed out. Wait for fresh ESP32 readings and try again.');
      render();
    }
    if (Date.now() >= nextCloudPoll && !document.hidden) void pollCloud();
  } else if (source === 'simulation') receive(sensor.read());
  else {
    if (wasLive && !live()) loseReadings('No fresh HX711 readings for 2 seconds. Check USB and HX711 wiring.');
    render();
  }
}, 200);
const usbUnavailable = 'USB serial is unavailable in this browser. Open the dashboard in desktop Chrome or Edge, or choose Simulation.';
if (storageWarning) feedback(storageWarning);
else if (calibration.current) feedback('Hardware calibration restored. Check zero after connecting; recalibrate if this is a different scale.');
if (source === 'hardware' && !navigator.serial) connectionMessage(usbUnavailable);
render();
if (source === 'cloud') void pollCloud();
