export const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;
export const CAPTURE_SAMPLES = 20;
const variance = values => {
  const mean = average(values);
  return values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
};
export const toGrams = (raw, calibration) => (raw - calibration.offset) / calibration.factor;
export const validCalibration = value => value && Number.isFinite(value.offset) && Number.isFinite(value.factor) && value.factor !== 0;

// Sensor response is independent of the calibration performed by the user.
export class SimulatedSensor {
  constructor(random = Math.random) { this.random = random; this.load = 0; }
  setLoad(grams) {
    if (!Number.isFinite(grams) || grams < 0 || grams > 10000) throw new Error('Enter a simulated load from 0 to 10,000 grams.');
    this.load = grams;
  }
  read() { return Math.round(100000 + this.load * 100 + (this.random() * 2 - 1) * 8); }
}

export class Calibration {
  constructor(saved = null) {
    this.current = validCalibration(saved) ? saved : null;
    this.step = this.current ? 'done' : 'empty';
    this.capture = null;
    this.empty = null;
    this.emptyVariance = 0;
  }
  restart() { this.cancel(); this.empty = null; this.step = 'empty'; }
  cancel() { this.capture = null; this.step = this.current ? 'done' : 'empty'; this.empty = null; }
  begin(kind, weight) {
    if (this.capture) throw new Error('A capture is already running.');
    if (kind === 'loaded' && (!Number.isFinite(weight) || weight <= 0)) throw new Error('Enter the known weight in grams, greater than zero.');
    if (kind === 'loaded' && this.empty === null) throw new Error('Capture the empty scale first.');
    if (kind === 'tare' && !this.current) throw new Error('Calibrate the scale before taring.');
    this.capture = { kind, weight, samples: [] };
  }
  sample(raw) {
    if (!this.capture) return null;
    const capture = this.capture;
    capture.samples.push(raw);
    if (capture.samples.length < CAPTURE_SAMPLES) return null;
    this.capture = null;
    const mean = average(capture.samples);
    if (capture.kind === 'empty') {
      this.empty = mean;
      this.emptyVariance = variance(capture.samples);
      this.step = 'loaded';
      return 'empty';
    }
    if (capture.kind === 'tare') {
      this.current = { ...this.current, offset: mean };
      return 'tare';
    }
    // Require a signal larger than both a small ADC floor and measured capture noise.
    const threshold = Math.max(20, 3 * Math.sqrt((this.emptyVariance + variance(capture.samples)) / CAPTURE_SAMPLES));
    if (Math.abs(mean - this.empty) <= threshold) throw new Error('No clear weight change detected. Place the known object on the scale, let it settle, and try again.');
    const next = { offset: this.empty, factor: (mean - this.empty) / capture.weight };
    if (!validCalibration(next)) throw new Error('Unable to calculate calibration. Check the weight and try again.');
    this.current = next;
    this.step = 'done';
    return 'calibrated';
  }
}
