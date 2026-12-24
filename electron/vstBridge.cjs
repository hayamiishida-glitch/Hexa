const { app } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

function boostProcessPriority(proc) {
  if (!proc || !proc.pid || !os.setPriority) return;
  try {
    const prio =
      os.constants?.priority?.PRIORITY_HIGH !== undefined
        ? os.constants.priority.PRIORITY_HIGH
        : -10;
    os.setPriority(proc.pid, prio);
  } catch {
    // Ignore if OS restricts priority elevation
  }
}

// ============================================================================
// Binary Wire Protocol Constants (matches native/hexa-vst-bridge/hexa_vst_bridge.cpp)
// ============================================================================
const WIRE_MAGIC = 0x41584548; // 'HEXA'
const HEADER_BYTES = 20;
const MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;

const MSG = {
  PING: 1,
  LOAD_PLUGIN: 2,
  UNLOAD_PLUGIN: 3,
  PROCESS_AUDIO: 4,
  SEND_MIDI: 5,
  SET_PARAM: 6,
  GET_PARAMS: 7,
  OPEN_EDITOR: 8,
  CLOSE_EDITOR: 9,
  GET_STATE: 10,
  SET_STATE: 11,
  SHUTDOWN: 12,
};

function findExecutable(candidates) {
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function getJuceHostExecutablePath() {
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';
  const names = isWin
    ? ['Hexa Native Host.exe', 'HexaNativeHost.exe']
    : isMac
      ? ['Hexa Native Host.app/Contents/MacOS/Hexa Native Host', 'Hexa Native Host', 'HexaNativeHost']
      : ['Hexa Native Host', 'HexaNativeHost'];

  const roots = [];
  if (app && app.isPackaged && process.resourcesPath) {
    roots.push(path.join(process.resourcesPath, 'bin'));
    roots.push(path.join(process.resourcesPath, 'native-host'));
  }
  roots.push(path.join(__dirname, '..', 'native-host', 'dist'));
  roots.push(path.join(__dirname, '..', 'native-host', 'build', 'HexaNativeHost_artefacts', 'Release'));
  roots.push(path.join(__dirname, '..', 'native-host', 'build-win', 'HexaNativeHost_artefacts', 'Release'));

  const candidates = [];
  for (const r of roots) {
    for (const n of names) candidates.push(path.join(r, n));
  }
  return findExecutable(candidates);
}

function getStandaloneBridgeExecutablePath() {
  const isWin = process.platform === 'win32';
  const exeName = isWin ? 'hexa-vst-bridge.exe' : 'hexa-vst-bridge';
  const candidates = [];
  if (app && app.isPackaged && process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'bin', exeName));
  }
  candidates.push(path.join(__dirname, '..', 'native', 'hexa-vst-bridge', 'dist', exeName));
  return findExecutable(candidates);
}

function toFloat32Array(input, expectedLen) {
  const len = Math.max(0, expectedLen | 0);
  if (input instanceof Float32Array) {
    if (!len || input.length === len) return input;
    const sized = new Float32Array(len);
    sized.set(input.subarray(0, len));
    return sized;
  }
  if (ArrayBuffer.isView(input)) {
    const view = new Float32Array(input.buffer, input.byteOffset, Math.floor(input.byteLength / 4));
    const sized = new Float32Array(len || view.length);
    sized.set(view.subarray(0, sized.length));
    return sized;
  }
  if (Array.isArray(input)) {
    const arr = Float32Array.from(input);
    if (!len || arr.length === len) return arr;
    const sized = new Float32Array(len);
    sized.set(arr.subarray(0, len));
    return sized;
  }
  return new Float32Array(len);
}

function float32ToBase64(input, frames) {
  const arr = toFloat32Array(input, frames);
  return Buffer.from(arr.buffer, arr.byteOffset, frames * 4).toString('base64');
}

function base64ToFloat32(b64, frames) {
  const out = new Float32Array(frames);
  if (typeof b64 !== 'string' || !b64) return out;
  const raw = Buffer.from(b64, 'base64');
  const bytes = Math.min(frames * 4, raw.length);
  if (bytes > 0) {
    new Uint8Array(out.buffer, out.byteOffset, bytes).set(raw.subarray(0, bytes));
  }
  return out;
}

// ============================================================================
// Client 1: Framed Binary IPC Client for native/hexa-vst-bridge
// ============================================================================
class BinaryBridgeClient {
  constructor(exePath) {
    this.exePath = exePath;
    this.proc = null;
    this.rxBuffer = Buffer.alloc(0);
    this.nextReqId = 1;
    this.pending = new Map();
    this.starting = null;
    this.lastError = null;
    this.lastStderr = '';
    this.lastExitCode = null;
    this.onDiagnostic = null;
  }

  isRunning() {
    return Boolean(
      this.proc &&
        !this.proc.killed &&
        this.proc.exitCode === null &&
        this.proc.stdin &&
        !this.proc.stdin.destroyed
    );
  }

  describeFailure(fallback) {
    const parts = [fallback];
    if (this.lastExitCode !== null && this.lastExitCode !== undefined) {
      parts.push(`exit code ${this.lastExitCode}`);
    }
    if (this.lastError) parts.push(this.lastError);
    if (this.lastStderr) parts.push(this.lastStderr.slice(0, 180));
    return parts.join(' — ');
  }

  ensureStarted(settleMs = 80) {
    if (this.isRunning()) return Promise.resolve(true);
    if (this.starting) return this.starting;

    this.lastError = null;
    this.lastStderr = '';
    this.lastExitCode = null;

    this.starting = new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        this.starting = null;
        resolve(ok);
      };

      try {
        const proc = spawn(this.exePath, [], {
          cwd: path.dirname(this.exePath),
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
        boostProcessPriority(proc);
        this.proc = proc;
        this.rxBuffer = Buffer.alloc(0);

        proc.stdout.on('data', (chunk) => this._onData(chunk));
        proc.stderr.on('data', (chunk) => {
          const msg = chunk.toString('utf8').trim();
          if (msg) {
            this.lastStderr = this.lastStderr ? `${this.lastStderr} ${msg}` : msg;
            console.error(`[hexa-vst-bridge] ${msg}`);
            if (typeof this.onDiagnostic === 'function') {
              for (const line of msg.split(/\r?\n/)) {
                if (line.trim()) this.onDiagnostic('bridge', line.trim());
              }
            }
          }
        });
        proc.on('error', (err) => {
          const detail = err?.message || String(err);
          this.lastError = detail;
          console.error('[hexa-vst-bridge] spawn error:', detail);
          if (typeof this.onDiagnostic === 'function') {
            this.onDiagnostic('fault', `hexa-vst-bridge spawn error: ${detail}`);
          }
          this._rejectAll(new Error(`Plugin host failed to start: ${detail}`));
          this.proc = null;
          finish(false);
        });
        proc.on('exit', (code, signal) => {
          this.lastExitCode = code;
          const why = signal ? `signal ${signal}` : `code ${code}`;
          console.error(`[hexa-vst-bridge] exited (${why})`);
          if (typeof this.onDiagnostic === 'function') {
            this.onDiagnostic('fault', `hexa-vst-bridge exited (${why})`);
          }
          this._rejectAll(new Error(`Plugin host exited (${why})`));
          this.proc = null;
          finish(false);
        });

        // Wait briefly so immediate startup failures (e.g., missing DLL / bad arch) are caught accurately
        timer = setTimeout(() => {
          finish(this.isRunning());
        }, settleMs);
      } catch (err) {
        this.lastError = err?.message || String(err);
        console.error('[hexa-vst-bridge] start exception:', this.lastError);
        this.proc = null;
        finish(false);
      }
    });
    return this.starting;
  }

  _rejectAll(err) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  _onData(chunk) {
    this.rxBuffer = this.rxBuffer.length === 0 ? chunk : Buffer.concat([this.rxBuffer, chunk]);
    while (this.rxBuffer.length >= HEADER_BYTES) {
      const magic = this.rxBuffer.readUInt32LE(0);
      if (magic !== WIRE_MAGIC) {
        console.error('[hexa-vst-bridge] Framing error: bad magic', magic.toString(16));
        this.rxBuffer = Buffer.alloc(0);
        this._rejectAll(new Error('VST bridge framing error'));
        return;
      }
      const msgType = this.rxBuffer.readUInt16LE(4);
      const flags = this.rxBuffer.readUInt16LE(6);
      const reqId = this.rxBuffer.readUInt32LE(8);
      const instanceId = this.rxBuffer.readUInt32LE(12);
      const payloadLen = this.rxBuffer.readUInt32LE(16);
      if (payloadLen > MAX_PAYLOAD_BYTES) {
        this.rxBuffer = Buffer.alloc(0);
        this._rejectAll(new Error('VST bridge payload exceeded limit'));
        return;
      }
      if (this.rxBuffer.length < HEADER_BYTES + payloadLen) return;

      const payload = Buffer.from(this.rxBuffer.subarray(HEADER_BYTES, HEADER_BYTES + payloadLen));
      this.rxBuffer = this.rxBuffer.subarray(HEADER_BYTES + payloadLen);

      const entry = this.pending.get(reqId);
      if (entry) {
        this.pending.delete(reqId);
        clearTimeout(entry.timer);
        entry.resolve({ msgType, flags, reqId, instanceId, payload });
      }
    }
  }

  async send(msgType, instanceId, payloadBuf, timeoutMs = 10000) {
    let ok = await this.ensureStarted();
    if (!ok || !this.isRunning()) {
      // One clean restart attempt in case the previous plugin host process exited unexpectedly
      ok = await this.ensureStarted(150);
    }
    if (!ok || !this.isRunning()) {
      throw new Error(this.describeFailure('Plugin host process could not start'));
    }
    const reqId = this.nextReqId++;
    const body = Buffer.isBuffer(payloadBuf) ? payloadBuf : payloadBuf ? Buffer.from(payloadBuf) : Buffer.alloc(0);
    const hdr = Buffer.allocUnsafe(HEADER_BYTES);
    hdr.writeUInt32LE(WIRE_MAGIC, 0);
    hdr.writeUInt16LE(msgType, 4);
    hdr.writeUInt16LE(0, 6);
    hdr.writeUInt32LE(reqId, 8);
    hdr.writeUInt32LE(instanceId >>> 0, 12);
    hdr.writeUInt32LE(body.length, 16);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error(`VST bridge request timed out (msgType=${msgType})`));
      }, timeoutMs);

      this.pending.set(reqId, { resolve, reject, timer });
      try {
        if (body.length > 0) {
          this.proc.stdin.write(Buffer.concat([hdr, body]));
        } else {
          this.proc.stdin.write(hdr);
        }
      } catch (err) {
        this.pending.delete(reqId);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  async sendJson(msgType, instanceId, obj, timeoutMs = 15000) {
    const payload = Buffer.from(JSON.stringify(obj || {}), 'utf8');
    const resp = await this.send(msgType, instanceId, payload, timeoutMs);
    const text = resp.payload.toString('utf8');
    try {
      return JSON.parse(text);
    } catch {
      return { ok: resp.flags === 0, error: text || 'Invalid JSON response from VST bridge' };
    }
  }

  async processAudio({ instanceId, numFrames, midi, samplePos, bpm, isPlaying, left, right }) {
    const frames = Math.max(1, Math.min(8192, numFrames | 0));
    const midiList = Array.isArray(midi) ? midi.slice(0, 512) : [];
    const inL = toFloat32Array(left, frames);
    const inR = toFloat32Array(right, frames);

    const payloadSize = 28 + midiList.length * 8 + frames * 2 * 4;
    const buf = Buffer.alloc(payloadSize);
    buf.writeUInt32LE(frames, 0);
    buf.writeUInt32LE(midiList.length, 4);
    buf.writeDoubleLE(Number(samplePos || 0), 8);
    buf.writeDoubleLE(Number(bpm || 120), 16);
    buf.writeUInt8(isPlaying ? 1 : 0, 24);

    let off = 28;
    for (const ev of midiList) {
      buf.writeUInt32LE(Math.max(0, Math.min(frames - 1, Number(ev.deltaFrames || 0))), off);
      buf.writeUInt8(Math.max(0, Math.min(255, Number(ev.status || 0))), off + 4);
      buf.writeUInt8(Math.max(0, Math.min(127, Number(ev.data1 || 0))), off + 5);
      buf.writeUInt8(Math.max(0, Math.min(127, Number(ev.data2 || 0))), off + 6);
      buf.writeUInt8(Math.max(0, Math.min(255, Number(ev.flags || 0))), off + 7);
      off += 8;
    }

    const byteCount = frames * 4;
    Buffer.from(inL.buffer, inL.byteOffset, byteCount).copy(buf, off);
    off += byteCount;
    Buffer.from(inR.buffer, inR.byteOffset, byteCount).copy(buf, off);

    const resp = await this.send(MSG.PROCESS_AUDIO, instanceId, buf, 450);
    if (resp.flags !== 0 || resp.payload.length < 4) {
      return { ok: false, error: 'Bridge audio processing failed' };
    }
    const outFrames = resp.payload.readUInt32LE(0);
    const outBytes = outFrames * 4;
    if (resp.payload.length < 4 + outBytes * 2) {
      return { ok: false, error: 'Short audio frame from VST bridge' };
    }

    const outL = new Float32Array(outFrames);
    const outR = new Float32Array(outFrames);
    new Uint8Array(outL.buffer).set(resp.payload.subarray(4, 4 + outBytes));
    new Uint8Array(outR.buffer).set(resp.payload.subarray(4 + outBytes, 4 + outBytes * 2));
    return { ok: true, frames: outFrames, left: outL, right: outR };
  }

  shutdown() {
    if (!this.proc) return;
    try {
      if (this.proc.stdin && !this.proc.stdin.destroyed) {
        const hdr = Buffer.alloc(HEADER_BYTES);
        hdr.writeUInt32LE(WIRE_MAGIC, 0);
        hdr.writeUInt16LE(MSG.SHUTDOWN, 4);
        hdr.writeUInt32LE(0, 8);
        hdr.writeUInt32LE(0, 12);
        hdr.writeUInt32LE(0, 16);
        this.proc.stdin.write(hdr);
        this.proc.stdin.end();
      }
    } catch {
      // ignore pipe errors on quit
    }
    const p = this.proc;
    this.proc = null;
    this._rejectAll(new Error('VST bridge shut down'));
    setTimeout(() => {
      try {
        if (!p.killed) p.kill();
      } catch {
        // ignore
      }
    }, 300);
  }
}

// ============================================================================
// Client 2: Line-Delimited JSON IPC Client for JUCE HexaNativeHost
// ============================================================================
class JuceHostClient {
  constructor(exePath) {
    this.exePath = exePath;
    this.proc = null;
    this.rl = null;
    this.nextReqId = 1;
    this.pending = new Map();
    this.starting = null;
    this.lastError = null;
    this.lastStderr = '';
    this.lastExitCode = null;
    this.onEvent = null;
    this.onDiagnostic = null;
  }

  isRunning() {
    return Boolean(
      this.proc &&
        !this.proc.killed &&
        this.proc.exitCode === null &&
        this.proc.stdin &&
        !this.proc.stdin.destroyed
    );
  }

  describeFailure(fallback) {
    const parts = [fallback];
    if (this.lastExitCode !== null && this.lastExitCode !== undefined) {
      parts.push(`exit code ${this.lastExitCode}`);
    }
    if (this.lastError) parts.push(this.lastError);
    if (this.lastStderr) parts.push(this.lastStderr.slice(0, 200));
    return parts.join(' — ');
  }

  ensureStarted(readyTimeoutMs = 4500) {
    if (this.isRunning()) return Promise.resolve(true);
    if (this.starting) return this.starting;

    this.lastError = null;
    this.lastStderr = '';
    this.lastExitCode = null;

    this.starting = new Promise((resolve) => {
      let settled = false;
      let readyTimer = null;
      const settle = (ok) => {
        if (settled) return;
        settled = true;
        if (readyTimer) {
          clearTimeout(readyTimer);
          readyTimer = null;
        }
        this.starting = null;
        resolve(ok);
      };

      try {
        const proc = spawn(this.exePath, [], {
          cwd: path.dirname(this.exePath),
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
        boostProcessPriority(proc);
        this.proc = proc;
        this.rl = readline.createInterface({ input: proc.stdout });

        this.rl.on('line', (line) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          let msg;
          try {
            msg = JSON.parse(trimmed);
          } catch {
            return;
          }
          if (msg && msg.event === 'ready') {
            settle(true);
            return;
          }
          if (msg && (msg.event === 'device_reset' || msg.event === 'diagnostic')) {
            if (typeof this.onEvent === 'function') {
              try {
                this.onEvent(msg);
              } catch {
                // ignore listener error
              }
            }
            return;
          }
          const reqId = msg && typeof msg.id === 'number' ? msg.id : null;
          if (reqId !== null && this.pending.has(reqId)) {
            const entry = this.pending.get(reqId);
            this.pending.delete(reqId);
            clearTimeout(entry.timer);
            entry.resolve(msg);
          }
        });

        proc.stderr.on('data', (chunk) => {
          const msg = chunk.toString('utf8').trim();
          if (msg) {
            this.lastStderr = this.lastStderr ? `${this.lastStderr} ${msg}` : msg;
            console.error(`[HexaNativeHost] ${msg}`);
            if (typeof this.onDiagnostic === 'function') {
              for (const line of msg.split(/\r?\n/)) {
                if (line.trim()) this.onDiagnostic('native', line.trim());
              }
            }
          }
        });
        proc.on('error', (err) => {
          const detail = err?.message || String(err);
          this.lastError = detail;
          console.error('[HexaNativeHost] spawn error:', detail);
          if (typeof this.onDiagnostic === 'function') {
            this.onDiagnostic('fault', `HexaNativeHost spawn error: ${detail}`);
          }
          this._rejectAll(new Error(`Plugin host failed to start: ${detail}`));
          this.proc = null;
          settle(false);
        });
        proc.on('exit', (code, signal) => {
          this.lastExitCode = code;
          const why = signal ? `signal ${signal}` : `code ${code}`;
          const extra = this.lastStderr ? ` (${this.lastStderr.slice(0, 160)})` : '';
          if (typeof this.onDiagnostic === 'function') {
            this.onDiagnostic('fault', `HexaNativeHost exited (${why})${extra}`);
          }
          this._rejectAll(new Error(`Plugin host exited (${why})${extra}`));
          if (this.rl) {
            try {
              this.rl.close();
            } catch {
              // ignore
            }
            this.rl = null;
          }
          this.proc = null;
          if (typeof this.onExit === 'function') {
            try {
              this.onExit(code, signal);
            } catch {
              // ignore
            }
          }
          settle(false);
        });

        // Bounded fallback: if the binary stays alive without emitting ready within timeout,
        // proceed if the process is still running so app startup never hangs.
        readyTimer = setTimeout(() => {
          settle(this.isRunning());
        }, readyTimeoutMs);
      } catch (err) {
        this.lastError = err?.message || String(err);
        console.error('[HexaNativeHost] start exception:', this.lastError);
        this.proc = null;
        settle(false);
      }
    });
    return this.starting;
  }

  _rejectAll(err) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  async send(cmd, body = {}, timeoutMs = 20000) {
    let ok = await this.ensureStarted();
    if (!ok || !this.isRunning()) {
      // One clean restart attempt in case the host was mid-exit from an earlier plugin crash
      ok = await this.ensureStarted(5000);
    }
    if (!ok || !this.isRunning()) {
      throw new Error(this.describeFailure('Hexa plugin host could not start'));
    }
    const id = this.nextReqId++;
    const line = JSON.stringify({ id, cmd, ...body }) + '\n';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(this.describeFailure(`Plugin host request timed out (cmd=${cmd})`)));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.proc.stdin.write(line, 'utf8');
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        this.proc = null;
        reject(err);
      }
    });
  }

  shutdown() {
    if (!this.proc) return;
    try {
      if (this.proc.stdin && !this.proc.stdin.destroyed) {
        this.proc.stdin.write(JSON.stringify({ id: 0, cmd: 'shutdown' }) + '\n');
        this.proc.stdin.end();
      }
    } catch {
      // ignore
    }
    const p = this.proc;
    this.proc = null;
    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }
    this._rejectAll(new Error('Plugin host shut down'));
    setTimeout(() => {
      try {
        if (!p.killed) p.kill();
      } catch {
        // ignore
      }
    }, 300);
  }
}

// ============================================================================
// Unified Manager (prefers JUCE for VST3/AU, hexa-vst-bridge for VST2/fallback)
// ============================================================================
function createVstBridgeManager() {
  let juceClient = null;
  let binaryClient = null;
  let nextPublicId = 1;
  // publicId -> { backend: 'juce' | 'binary', nativeId: number, format: string }
  const instanceMap = new Map();
  // Deduplicate in-flight editor launches so spam clicks never open duplicate plugin windows
  const inFlightEditorOpens = new Map();
  const openEditorIds = new Set();
  const diagnostics = [];
  let eventListener = null;

  function recordDiagnostic(category, message) {
    const text = String(message || '').trim();
    if (!text) return;
    const entry = {
      timestamp: Date.now(),
      time: new Date().toLocaleTimeString([], { hour12: false }),
      category: String(category || 'bridge'),
      message: text,
    };
    diagnostics.push(entry);
    if (diagnostics.length > 250) {
      diagnostics.splice(0, diagnostics.length - 250);
    }
    if (eventListener) {
      try {
        eventListener({ event: 'diagnostic', entry });
      } catch {
        // ignore
      }
    }
  }

  function clearBackendInstances(backendName) {
    for (const [pubId, ref] of instanceMap.entries()) {
      if (ref.backend === backendName) {
        instanceMap.delete(pubId);
        openEditorIds.delete(pubId);
        inFlightEditorOpens.delete(pubId);
      }
    }
  }

  function refreshClients() {
    if (!juceClient) {
      const jucePath = getJuceHostExecutablePath();
      if (jucePath) {
        juceClient = new JuceHostClient(jucePath);
        juceClient.onExit = () => clearBackendInstances('juce');
        juceClient.onDiagnostic = (cat, msg) => recordDiagnostic(cat, msg);
        juceClient.onEvent = (msg) => {
          if (msg.event === 'device_reset') {
            const dev = msg.device && typeof msg.device === 'object' ? msg.device : msg;
            recordDiagnostic(
              'audio',
              `Hardware/ASIO reset: ${dev.currentType || 'Audio'} | actual=${dev.actualSampleRate || dev.sampleRate || 0}Hz / ${dev.actualBufferSize || dev.bufferSize || 0} smp | open=${dev.deviceOpen !== false}`
            );
            if (eventListener) {
              try {
                eventListener({ event: 'device_reset', payload: dev });
              } catch {
                // ignore
              }
            }
          } else if (msg.event === 'diagnostic') {
            recordDiagnostic(msg.category || 'native', msg.message || '');
          }
        };
      }
    }
    if (!binaryClient) {
      const binPath = getStandaloneBridgeExecutablePath();
      if (binPath) {
        binaryClient = new BinaryBridgeClient(binPath);
        binaryClient.onDiagnostic = (cat, msg) => recordDiagnostic(cat, msg);
      }
    }
  }

  function detectFormat(filePath, requested) {
    if (requested && requested !== 'AUTO') return String(requested).toUpperCase();
    const lower = String(filePath || '').toLowerCase();
    if (lower.endsWith('.vst3')) return 'VST3';
    if (lower.endsWith('.component')) return 'AU';
    return 'VST2';
  }

  return {
    async getStatus() {
      refreshClients();
      const caps = new Set();
      let running = false;
      const backends = [];

      if (juceClient) {
        backends.push('juce');
        try {
          const jStatus = await juceClient.send('status', {}, 5000);
          if (jStatus?.ok) {
            running = true;
            if (Array.isArray(jStatus.capabilities)) {
              for (const c of jStatus.capabilities) caps.add(String(c).toLowerCase());
            } else {
              caps.add('vst3');
            }
          }
        } catch {
          // JUCE binary present but not responding yet
        }
      }

      if (binaryClient) {
        backends.push('hexa-vst-bridge');
        try {
          const bStatus = await binaryClient.sendJson(MSG.PING, 0, {}, 5000);
          if (bStatus?.ok) {
            running = true;
            if (Array.isArray(bStatus.capabilities)) {
              for (const c of bStatus.capabilities) caps.add(String(c).toLowerCase());
            }
          }
        } catch {
          // Binary bridge present but not responding yet
        }
      }

      const available = backends.length > 0;
      return {
        available,
        running,
        platform: process.platform,
        arch: process.arch,
        backend: juceClient ? 'juce' : binaryClient ? 'hexa-vst-bridge' : 'none',
        backends,
        capabilities: Array.from(caps),
        reason: available
          ? null
          : 'Plugin host service is not installed in this build.',
      };
    },

    async loadPlugin(opts = {}) {
      refreshClients();
      const filePath = String(opts.path || opts.filePath || '').trim();
      if (!filePath) {
        return { ok: false, error: 'Plugin file path is required.' };
      }
      if (!fs.existsSync(filePath)) {
        return { ok: false, error: `Plugin file not found: ${filePath}` };
      }

      const format = detectFormat(filePath, opts.format);
      const sampleRate = Number(opts.sampleRate) || 48000;
      const blockSize = Math.max(64, Math.min(2048, Number(opts.blockSize) || 128));
      const initialStateBase64 = String(opts.initialStateBase64 || opts.stateBase64 || '');

      // Build ordered backend attempts:
      // - VST3 & AU prefer JUCE HexaNativeHost (full COM/Cocoa + native GUI + ASIO/WASAPI), fallback to hexa-vst-bridge
      // - VST2 prefers hexa-vst-bridge (direct VSTPluginMain without SDK license), fallback to JUCE if compiled with VST2 SDK
      const attempts = [];
      if (format === 'VST2') {
        if (binaryClient) attempts.push('binary');
        if (juceClient) attempts.push('juce');
      } else {
        if (juceClient) attempts.push('juce');
        if (binaryClient) attempts.push('binary');
      }

      if (attempts.length === 0) {
        return {
          ok: false,
          error:
            'Plugin host service is not installed in this build. Please install the latest Hexa desktop release.',
        };
      }

      const rawErrors = [];
      let userError = null;
      for (const backend of attempts) {
        try {
          let res;
          if (backend === 'juce') {
            res = await juceClient.send(
              'load',
              { path: filePath, format, sampleRate, blockSize, initialStateBase64 },
              30000
            );
          } else {
            res = await binaryClient.sendJson(
              MSG.LOAD_PLUGIN,
              0,
              { path: filePath, format, sampleRate, blockSize, stateBase64: initialStateBase64 },
              30000
            );
          }

          if (res?.ok && res.instanceId) {
            const publicId = nextPublicId++;
            instanceMap.set(publicId, { backend, nativeId: res.instanceId, format: res.format || format });
            recordDiagnostic(
              'vst',
              `Loaded ${res.format || format} "${res.name || path.basename(filePath)}" (${backend}) sr=${sampleRate}Hz bs=${blockSize} pdc=${res.latencySamples ?? 0} restored=${Boolean(res.stateRestored)}`
            );
            return {
              ...res,
              instanceId: publicId,
              backend,
            };
          }
          const msg = String(res?.error || `Could not load ${path.basename(filePath)}`);
          rawErrors.push(`[${backend}] ${msg}`);
          if (!userError && !/hexa-vst-bridge|HexaNativeHost|\[binary\]|\[juce\]|VST2 SDK/i.test(msg)) {
            userError = msg;
          }
        } catch (err) {
          const msg = String(err?.message || err);
          rawErrors.push(`[${backend}] ${msg}`);
        }
      }

      console.error('[Hexa VST] Plugin load failed:', rawErrors.join(' | '));
      recordDiagnostic('fault', `Load failed for ${path.basename(filePath)}: ${rawErrors.join(' | ')}`);
      const baseName = path.basename(filePath);
      const fallbackMsg =
        format === 'VST2'
          ? `Could not load "${baseName}" (VST2). Make sure it is a valid 64-bit VST2 plugin and restart Hexa if a previous plugin crashed.`
          : `Could not load "${baseName}" (${format}). Make sure it is a valid 64-bit plugin and installed properly.`;
      return { ok: false, error: userError || fallbackMsg };
    },

    async unloadPlugin(instanceId) {
      const numericId = Number(instanceId);
      const ref = instanceMap.get(numericId);
      if (!ref) return { ok: true };
      instanceMap.delete(numericId);
      openEditorIds.delete(numericId);
      inFlightEditorOpens.delete(numericId);
      try {
        if (ref.backend === 'juce' && juceClient) {
          return await juceClient.send('unload', { instanceId: ref.nativeId }, 5000);
        }
        if (ref.backend === 'binary' && binaryClient) {
          return await binaryClient.sendJson(MSG.UNLOAD_PLUGIN, ref.nativeId, {}, 5000);
        }
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
      return { ok: true };
    },

    async processBlock(opts = {}) {
      const ref = instanceMap.get(Number(opts.instanceId));
      if (!ref) return { ok: false, error: 'Plugin instance not loaded' };
      try {
        if (ref.backend === 'binary' && binaryClient) {
          return await binaryClient.processAudio({
            instanceId: ref.nativeId,
            numFrames: opts.numFrames,
            midi: opts.midi,
            samplePos: opts.samplePos,
            bpm: opts.bpm,
            isPlaying: opts.isPlaying,
            left: opts.left,
            right: opts.right,
          });
        }
        if (ref.backend === 'juce' && juceClient) {
          const frames = Math.max(1, Math.min(8192, opts.numFrames | 0));
          const res = await juceClient.send(
            'process_audio',
            {
              instanceId: ref.nativeId,
              numFrames: frames,
              midi: opts.midi || [],
              samplePos: opts.samplePos || 0,
              bpm: opts.bpm || 120,
              isPlaying: Boolean(opts.isPlaying),
              binaryAudio: true,
              leftB64: float32ToBase64(opts.left, frames),
              rightB64: float32ToBase64(opts.right, frames),
            },
            450
          );
          if (res?.ok && typeof res.leftB64 === 'string' && typeof res.rightB64 === 'string') {
            const outFrames = Math.max(1, Number(res.frames) || frames);
            return {
              ok: true,
              frames: outFrames,
              left: base64ToFloat32(res.leftB64, outFrames),
              right: base64ToFloat32(res.rightB64, outFrames),
            };
          }
          if (res?.ok && Array.isArray(res.left) && Array.isArray(res.right)) {
            return {
              ok: true,
              frames: res.frames || frames,
              left: Float32Array.from(res.left),
              right: Float32Array.from(res.right),
            };
          }
          return { ok: false, error: res?.error || 'Plugin audio processing failed.' };
        }
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
      return { ok: false, error: 'Bridge unavailable' };
    },

    async sendMidi(instanceId, events = []) {
      const ref = instanceMap.get(Number(instanceId));
      if (!ref) return { ok: false, error: 'Plugin instance not loaded' };
      try {
        if (ref.backend === 'juce' && juceClient) {
          return await juceClient.send('send_midi', { instanceId: ref.nativeId, events }, 3000);
        }
        if (ref.backend === 'binary' && binaryClient) {
          return await binaryClient.sendJson(MSG.SEND_MIDI, ref.nativeId, { events }, 3000);
        }
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
      return { ok: false, error: 'Bridge unavailable' };
    },

    async setParam(instanceId, paramId, value) {
      const ref = instanceMap.get(Number(instanceId));
      if (!ref) return { ok: false, error: 'Plugin instance not loaded' };
      try {
        if (ref.backend === 'juce' && juceClient) {
          return await juceClient.send(
            'set_param',
            { instanceId: ref.nativeId, paramId: Number(paramId), value: Number(value) },
            5000
          );
        }
        if (ref.backend === 'binary' && binaryClient) {
          return await binaryClient.sendJson(
            MSG.SET_PARAM,
            ref.nativeId,
            { paramId: Number(paramId), value: Number(value) },
            5000
          );
        }
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
      return { ok: false, error: 'Bridge unavailable' };
    },

    async getParams(instanceId) {
      const ref = instanceMap.get(Number(instanceId));
      if (!ref) return { ok: false, params: [], error: 'Plugin instance not loaded' };
      try {
        if (ref.backend === 'juce' && juceClient) {
          return await juceClient.send('get_params', { instanceId: ref.nativeId }, 5000);
        }
        if (ref.backend === 'binary' && binaryClient) {
          return await binaryClient.sendJson(MSG.GET_PARAMS, ref.nativeId, {}, 5000);
        }
      } catch (err) {
        return { ok: false, params: [], error: err?.message || String(err) };
      }
      return { ok: false, params: [], error: 'Bridge unavailable' };
    },

    async openEditor(instanceId, parentHwnd = '') {
      const numericId = Number(instanceId);
      const ref = instanceMap.get(numericId);
      if (!ref) return { ok: false, error: 'Plugin instance not loaded' };
      const existingPromise = inFlightEditorOpens.get(numericId);
      if (existingPromise) return existingPromise;

      const task = (async () => {
        try {
          let res;
          if (ref.backend === 'juce' && juceClient) {
            res = await juceClient.send(
              'open_editor',
              { instanceId: ref.nativeId, parentHwnd: String(parentHwnd || '') },
              15000
            );
          } else if (ref.backend === 'binary' && binaryClient) {
            res = await binaryClient.sendJson(
              MSG.OPEN_EDITOR,
              ref.nativeId,
              { parentHwnd: String(parentHwnd || '') },
              15000
            );
          } else {
            return { ok: false, error: 'Plugin host unavailable' };
          }
          if (res?.ok) {
            openEditorIds.add(numericId);
          }
          return res;
        } catch (err) {
          return { ok: false, error: err?.message || String(err) };
        } finally {
          inFlightEditorOpens.delete(numericId);
        }
      })();

      inFlightEditorOpens.set(numericId, task);
      return task;
    },

    async closeEditor(instanceId) {
      const numericId = Number(instanceId);
      const ref = instanceMap.get(numericId);
      openEditorIds.delete(numericId);
      if (!ref) return { ok: true };
      try {
        if (ref.backend === 'juce' && juceClient) {
          return await juceClient.send('close_editor', { instanceId: ref.nativeId }, 5000);
        }
        if (ref.backend === 'binary' && binaryClient) {
          return await binaryClient.sendJson(MSG.CLOSE_EDITOR, ref.nativeId, {}, 5000);
        }
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
      return { ok: true };
    },

    async getState(instanceId) {
      const ref = instanceMap.get(Number(instanceId));
      if (!ref) return { ok: false, stateBase64: '', error: 'Plugin instance not loaded' };
      try {
        let res;
        if (ref.backend === 'juce' && juceClient) {
          res = await juceClient.send('get_state', { instanceId: ref.nativeId }, 8000);
        } else if (ref.backend === 'binary' && binaryClient) {
          res = await binaryClient.sendJson(MSG.GET_STATE, ref.nativeId, {}, 8000);
        } else {
          return { ok: false, stateBase64: '', error: 'Bridge unavailable' };
        }
        const b64 = String(res?.stateBase64 || '');
        const bytes = Number(res?.byteLength ?? Math.floor((b64.length * 3) / 4));
        recordDiagnostic('state', `Saved VST state (${ref.backend}/${ref.format}) bytes=${bytes} ok=${Boolean(res?.ok)}`);
        return res;
      } catch (err) {
        recordDiagnostic('fault', `getState error (${ref.backend}): ${err?.message || err}`);
        return { ok: false, stateBase64: '', error: err?.message || String(err) };
      }
    },

    async setState(instanceId, stateBase64) {
      const ref = instanceMap.get(Number(instanceId));
      if (!ref) return { ok: false, error: 'Plugin instance not loaded' };
      const encoded = String(stateBase64 || '');
      try {
        let res;
        if (ref.backend === 'juce' && juceClient) {
          res = await juceClient.send(
            'set_state',
            { instanceId: ref.nativeId, stateBase64: encoded },
            8000
          );
        } else if (ref.backend === 'binary' && binaryClient) {
          res = await binaryClient.sendJson(
            MSG.SET_STATE,
            ref.nativeId,
            { stateBase64: encoded },
            8000
          );
        } else {
          return { ok: false, error: 'Bridge unavailable' };
        }
        recordDiagnostic(
          'state',
          `Restored VST state (${ref.backend}/${ref.format}) payloadLen=${encoded.length} ok=${Boolean(res?.ok)}`
        );
        return res;
      } catch (err) {
        recordDiagnostic('fault', `setState error (${ref.backend}): ${err?.message || err}`);
        return { ok: false, error: err?.message || String(err) };
      }
    },

    async scanNativePlugins(folders = []) {
      refreshClients();
      if (!juceClient) {
        return { ok: false, plugins: [], error: 'Plugin scanner host is not installed in this build.' };
      }
      try {
        return await juceClient.send('scan', { folders }, 60000);
      } catch (err) {
        return { ok: false, plugins: [], error: err?.message || String(err) };
      }
    },

    async listAudioDevices() {
      refreshClients();
      if (!juceClient) {
        return { ok: false, deviceTypes: [], error: 'Audio device engine is not installed.' };
      }
      try {
        return await juceClient.send('list_audio_devices', {}, 8000);
      } catch (err) {
        return { ok: false, deviceTypes: [], error: err?.message || String(err) };
      }
    },

    async setAudioDevice(opts = {}) {
      refreshClients();
      if (!juceClient) {
        return { ok: false, error: 'Audio device engine is not installed.' };
      }
      try {
        return await juceClient.send('set_audio_device', opts, 8000);
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
    },

    async openAudioControlPanel() {
      refreshClients();
      if (!juceClient) {
        return { ok: false, error: 'Audio device engine is not installed.' };
      }
      try {
        return await juceClient.send('open_audio_control_panel', {}, 15000);
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
    },

    async listMidiDevices() {
      refreshClients();
      if (!juceClient) {
        return { ok: false, inputs: [], outputs: [] };
      }
      try {
        return await juceClient.send('list_midi_devices', {}, 5000);
      } catch (err) {
        return { ok: false, inputs: [], outputs: [], error: err?.message || String(err) };
      }
    },

    async setLiveTrack(instanceId, enabled, monitor = false) {
      const ref = instanceMap.get(Number(instanceId));
      if (!ref || ref.backend !== 'juce' || !juceClient) {
        return { ok: false, error: 'Live native track routing requires the JUCE native host.' };
      }
      try {
        return await juceClient.send(
          'set_live_track',
          { instanceId: ref.nativeId, enabled: Boolean(enabled), monitor: Boolean(monitor) },
          5000
        );
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
    },

    async setNativeMonitor(enabled) {
      refreshClients();
      if (!juceClient) return { ok: false, error: 'Native audio engine is not installed.' };
      try {
        return await juceClient.send('set_native_monitor', { enabled: Boolean(enabled) }, 3000);
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
    },

    async startNativeRecording(filePath) {
      refreshClients();
      if (!juceClient) return { ok: false, error: 'Native audio engine is not installed.' };
      try {
        return await juceClient.send('start_native_recording', { filePath: String(filePath || '') }, 5000);
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
    },

    async stopNativeRecording() {
      refreshClients();
      if (!juceClient) return { ok: false, error: 'Native audio engine is not installed.' };
      try {
        return await juceClient.send('stop_native_recording', {}, 8000);
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
    },

    async getNativeMeters() {
      if (!juceClient || !juceClient.isRunning()) return { ok: false };
      try {
        return await juceClient.send('get_native_meters', {}, 1500);
      } catch {
        return { ok: false };
      }
    },

    async getDiagnostics() {
      let nativeEntries = [];
      if (juceClient && juceClient.isRunning()) {
        try {
          const res = await juceClient.send('get_diagnostics', {}, 3000);
          if (res?.ok && Array.isArray(res.entries)) {
            nativeEntries = res.entries;
          }
        } catch {
          // ignore
        }
      }
      return {
        ok: true,
        entries: diagnostics.slice(-150),
        nativeEntries,
      };
    },

    setEventListener(cb) {
      eventListener = typeof cb === 'function' ? cb : null;
    },

    async prestart() {
      refreshClients();
      const [juceRunning, binaryRunning] = await Promise.all([
        juceClient ? juceClient.ensureStarted(4500).catch(() => false) : Promise.resolve(false),
        binaryClient ? binaryClient.ensureStarted().catch(() => false) : Promise.resolve(false),
      ]);
      return {
        juceRunning: Boolean(juceRunning),
        binaryRunning: Boolean(binaryRunning),
        jucePath: juceClient ? juceClient.exePath : null,
        binaryPath: binaryClient ? binaryClient.exePath : null,
      };
    },

    async resetSession() {
      const entries = Array.from(instanceMap.entries());
      instanceMap.clear();
      openEditorIds.clear();
      inFlightEditorOpens.clear();
      const tasks = [];
      for (const [, ref] of entries) {
        if (ref.backend === 'juce' && juceClient && juceClient.isRunning()) {
          tasks.push(juceClient.send('unload', { instanceId: ref.nativeId }, 3000).catch(() => {}));
        } else if (ref.backend === 'binary' && binaryClient && binaryClient.isRunning()) {
          tasks.push(binaryClient.sendJson(MSG.UNLOAD_PLUGIN, ref.nativeId, {}, 3000).catch(() => {}));
        }
      }
      if (juceClient && juceClient.isRunning()) {
        tasks.push(juceClient.send('set_native_monitor', { enabled: false }, 2000).catch(() => {}));
      }
      await Promise.all(tasks);
    },

    shutdown() {
      instanceMap.clear();
      openEditorIds.clear();
      inFlightEditorOpens.clear();
      if (juceClient) {
        juceClient.shutdown();
        juceClient = null;
      }
      if (binaryClient) {
        binaryClient.shutdown();
        binaryClient = null;
      }
    },
  };
}

module.exports = { createVstBridgeManager };
