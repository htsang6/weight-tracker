// USB boot logs and incomplete JSON lines are ignored. Limit buffering so a
// wrong firmware cannot grow memory without bound. All samples are signed ADC counts.
export class ReadingParser {
  constructor(onReading, onError) {
    this.onReading = onReading;
    this.onError = onError;
    this.pending = '';
    this.discard = false;
  }
  push(text) {
    for (const char of text) {
      if (char === '\n') {
        if (!this.discard) this.line(this.pending.trim());
        this.pending = '';
        this.discard = false;
      } else if (!this.discard) {
        this.pending += char;
        if (this.pending.length > 1024) { this.pending = ''; this.discard = true; }
      }
    }
  }
  line(line) {
    let data;
    try { data = JSON.parse(line); } catch { return; }
    if (!data || typeof data !== 'object') return;
    if (data.type === 'error' && typeof data.message === 'string') this.onError(data.message.slice(0, 240));
    if (data.type !== 'reading') return;
    if (!Number.isInteger(data.raw) || data.raw <= -8388608 || data.raw >= 8388607) {
      this.onError('Invalid or saturated HX711 reading. Check wiring and scale capacity.');
      return;
    }
    this.onReading(data.raw);
  }
}

export class SerialSensor {
  constructor(onReading, onError, onDisconnect) {
    this.onReading = onReading;
    this.onError = onError;
    this.onDisconnect = onDisconnect;
    this.port = null;
    this.reader = null;
    this.stopping = false;
    this.finished = null;
  }
  async connect() {
    if (!globalThis.navigator?.serial) throw new Error('USB serial requires desktop Chrome or Edge. Open this page on http://127.0.0.1:8765.');
    // Must be called directly from the Connect button's user gesture.
    const port = await navigator.serial.requestPort();
    await port.open({ baudRate: 115200 });
    this.port = port;
    this.stopping = false;
    this.finished = this.readLoop();
  }
  async readLoop() {
    const parser = new ReadingParser(this.onReading, this.onError);
    const decoder = new TextDecoder();
    let message = 'Disconnected. Connect your ESP32 to resume.';
    try {
      this.reader = this.port.readable.getReader();
      while (!this.stopping) {
        const { value, done } = await this.reader.read();
        if (done || this.stopping) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
    } catch (error) {
      if (!this.stopping) message = `USB connection lost: ${error.message}`;
    } finally {
      this.reader?.releaseLock();
      this.reader = null;
      try { await this.port.close(); } catch { /* Unplugging can close it first. */ }
      this.port = null;
      this.onDisconnect(message);
    }
  }
  async disconnect() {
    this.stopping = true;
    try { await this.reader?.cancel(); } catch { /* Device may already be gone. */ }
    await this.finished;
  }
}
