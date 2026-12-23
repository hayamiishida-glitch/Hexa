export interface MidiControllerProfile {
  id: string;
  brand: string;
  model: string;
  matchKeywords: string[];
  formFactor: string;
  compatibility: 'Plug & Play' | 'Class-Compliant USB MIDI' | 'Controller Mapping';
  features: string[];
  setupTip: string;
}

export interface DetectedMidiDevice {
  id: string;
  name: string;
  manufacturer: string;
  state: 'connected' | 'disconnected';
  direction: 'input' | 'output';
  matchedProfile?: MidiControllerProfile;
}

export interface MidiNoteEvent {
  type: 'noteon' | 'noteoff' | 'cc';
  channel: number;
  note: number;
  velocity: number; // 0..1
  ccNumber?: number;
  ccValue?: number; // 0..1
  deviceName: string;
}

export const MIDI_CONTROLLER_COMPATIBILITY_LIST: MidiControllerProfile[] = [
  {
    id: 'akai-mpk-mini',
    brand: 'Akai Professional',
    model: 'MPK Mini Mk3 / Play / Plus',
    matchKeywords: ['mpk', 'akai'],
    formFactor: '25-Key + 8 MPC Pads + 8 Knobs',
    compatibility: 'Plug & Play',
    features: ['Velocity keys & drum pads', 'Sustain & octave shift', 'USB bus-powered'],
    setupTip: 'Connect via USB; drum pads send MIDI notes 36–43 matching Hexa Drum Kit lanes.',
  },
  {
    id: 'novation-launchkey',
    brand: 'Novation',
    model: 'Launchkey Mini / 25 / 37 / 49 / 61',
    matchKeywords: ['launchkey', 'novation', 'launchpad'],
    formFactor: '25–61 Keys + 16 RGB Pads',
    compatibility: 'Plug & Play',
    features: ['Chord & scale modes', 'Velocity pads', 'Pots/Faders CC output'],
    setupTip: 'Works over standard USB MIDI out of the box with zero driver installation.',
  },
  {
    id: 'arturia-minilab',
    brand: 'Arturia',
    model: 'MiniLab 3 / KeyLab Essential',
    matchKeywords: ['arturia', 'minilab', 'keylab', 'microlab'],
    formFactor: '25–61 Keys + 8 Pads + Encoders',
    compatibility: 'Plug & Play',
    features: ['Aftertouch / velocity', '8 rotary encoders', 'Pitch & mod touch strips'],
    setupTip: 'Switch Arturia preset memory to DAW or Arturia mode for immediate MIDI notes & CC.',
  },
  {
    id: 'ni-komplete-kontrol',
    brand: 'Native Instruments',
    model: 'Komplete Kontrol A-Series / M32 / S-Series',
    matchKeywords: ['komplete', 'maschine', 'native instruments', 'm32'],
    formFactor: '32–88 Keys + OLED + Encoders',
    compatibility: 'Class-Compliant USB MIDI',
    features: ['Fatar / NI keybed', 'Velocity + Sustain pedal', 'DAW MIDI mode'],
    setupTip: 'Use Shift + MIDI button on NI hardware if keys do not emit standard MIDI immediately.',
  },
  {
    id: 'korg-nano-microkey',
    brand: 'Korg',
    model: 'microKEY / nanoKEY2 / nanoPAD2',
    matchKeywords: ['korg', 'microkey', 'nanokey', 'nanopad', 'nanokontrol'],
    formFactor: 'Ultra-compact Portable Keyboard / Pads',
    compatibility: 'Class-Compliant USB MIDI',
    features: ['Low-latency USB MIDI', 'Octave +/- buttons', 'Bluetooth MIDI (Air models)'],
    setupTip: 'Supports both wired USB and Bluetooth LE MIDI on Windows 10/11 & macOS.',
  },
  {
    id: 'm-audio-oxygen',
    brand: 'M-Audio',
    model: 'Oxygen Pro / Keystation 49 / 61 / 88',
    matchKeywords: ['m-audio', 'oxygen', 'keystation', 'axiom'],
    formFactor: '49–88 Semi-Weighted Keys',
    compatibility: 'Plug & Play',
    features: ['Full-range piano keybed', 'Sustain pedal jack', 'Pitch & Mod wheels'],
    setupTip: 'Arm any MIDI or Drum track in Hexa to play live or record into clips.',
  },
  {
    id: 'roland-a-pro',
    brand: 'Roland',
    model: 'A-49 / A-88MKII / FP Digital Pianos',
    matchKeywords: ['roland', 'a-49', 'a-88', 'fp-'],
    formFactor: 'Weighted / Synth-Action Keyboards',
    compatibility: 'Class-Compliant USB MIDI',
    features: ['Dynamic key velocity', 'D-Beam / Controller knobs', 'USB Audio+MIDI interface'],
    setupTip: 'Set USB Driver mode to GENERIC/Vender if Windows prompts on first plug-in.',
  },
  {
    id: 'ableton-push',
    brand: 'Ableton / Generic Grid',
    model: 'Push / Alesis V-Series / Nektar Impact',
    matchKeywords: ['push', 'alesis', 'nektar', 'impact', 'midi'],
    formFactor: 'Grid Pads & Key Controllers',
    compatibility: 'Controller Mapping',
    features: ['Standard Note On/Off', 'Velocity expression', 'Multi-channel support'],
    setupTip: 'Any class-compliant USB MIDI device automatically connects when plugged in.',
  },
];

export function matchMidiProfile(name: string, manufacturer: string): MidiControllerProfile | undefined {
  const hay = `${name} ${manufacturer}`.toLowerCase();
  return MIDI_CONTROLLER_COMPATIBILITY_LIST.find((profile) =>
    profile.matchKeywords.some((kw) => hay.includes(kw))
  );
}

export function isWebMidiSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
}

export class HexaMidiManager {
  private access: MIDIAccess | null = null;
  private devicesListeners = new Set<(devices: DetectedMidiDevice[]) => void>();
  private messageListeners = new Set<(ev: MidiNoteEvent) => void>();
  private devices: DetectedMidiDevice[] = [];
  private initPromise: Promise<DetectedMidiDevice[]> | null = null;
  private errorMessage: string | null = null;
  private nativeHardwareDevices: DetectedMidiDevice[] = [];

  public async init(): Promise<DetectedMidiDevice[]> {
    // Check if C++ native host is running in desktop Electron
    if (typeof window !== 'undefined' && window.hexaVst?.listMidiDevices) {
      try {
        const res = await window.hexaVst.listMidiDevices();
        if (res && res.ok && Array.isArray(res.inputs)) {
          this.nativeHardwareDevices = res.inputs.map((d) => ({
            id: d.id,
            name: d.name || 'PC Hardware MIDI',
            manufacturer: 'Hardware Direct',
            state: 'connected' as const,
            direction: 'input' as const,
            matchedProfile: matchMidiProfile(d.name, 'Hardware Direct'),
          }));
        }
      } catch {
        // Fallback to Web MIDI
      }
    }

    if (!isWebMidiSupported()) {
      if (this.nativeHardwareDevices.length > 0) {
        this.devices = [...this.nativeHardwareDevices];
        this.devicesListeners.forEach((cb) => cb(this.devices));
        return this.devices;
      }
      this.errorMessage = 'MIDI API unavailable in this runtime.';
      return [];
    }
    if (this.access) {
      this.refreshDevices();
      return this.devices;
    }
    if (this.initPromise) return this.initPromise;

    const requestWithRetry = async (retries = 3, delayMs = 500): Promise<MIDIAccess> => {
      try {
        return await navigator.requestMIDIAccess({ sysex: false });
      } catch (err) {
        try {
          return await navigator.requestMIDIAccess({ sysex: true });
        } catch {
          if (retries <= 0) throw err;
          await new Promise((r) => setTimeout(r, delayMs));
          return requestWithRetry(retries - 1, delayMs * 1.5);
        }
      }
    };

    this.initPromise = requestWithRetry(3, 400)
      .then((access) => {
        this.access = access;
        this.errorMessage = null;
        access.onstatechange = () => {
          this.bindInputs();
          this.refreshDevices();
        };
        this.bindInputs();
        this.refreshDevices();
        return this.devices;
      })
      .catch((err) => {
        this.errorMessage = err instanceof Error ? err.message : 'MIDI permission denied.';
        this.initPromise = null;
        if (this.nativeHardwareDevices.length > 0) {
          this.devices = [...this.nativeHardwareDevices];
          this.devicesListeners.forEach((cb) => cb(this.devices));
        }
        return this.devices;
      });

    return this.initPromise;
  }

  public async reconnect(): Promise<DetectedMidiDevice[]> {
    this.access = null;
    this.initPromise = null;
    return this.init();
  }

  public getDevices(): DetectedMidiDevice[] {
    return this.devices;
  }

  public getError(): string | null {
    return this.errorMessage;
  }

  public subscribeDevices(cb: (devices: DetectedMidiDevice[]) => void): () => void {
    this.devicesListeners.add(cb);
    cb(this.devices);
    return () => this.devicesListeners.delete(cb);
  }

  public subscribeMessages(cb: (ev: MidiNoteEvent) => void): () => void {
    this.messageListeners.add(cb);
    return () => this.messageListeners.delete(cb);
  }

  private bindInputs(): void {
    if (!this.access) return;
    this.access.inputs.forEach((input) => {
      if (typeof input.open === 'function' && input.connection !== 'open') {
        input.open().catch(() => {});
      }
      input.onmidimessage = (msg) => {
        const data = msg.data;
        if (!data || data.length < 2) return;
        const status = data[0] & 0xf0;
        const channel = data[0] & 0x0f;
        const d1 = data[1];
        const d2 = data.length > 2 ? data[2] : 0;
        const deviceName = input.name || 'MIDI Input';

        if (status === 0x90 && d2 > 0) {
          const ev: MidiNoteEvent = {
            type: 'noteon',
            channel,
            note: d1,
            velocity: Math.max(0.05, Math.min(1, d2 / 127)),
            deviceName,
          };
          this.messageListeners.forEach((cb) => cb(ev));
        } else if (status === 0x80 || (status === 0x90 && d2 === 0)) {
          const ev: MidiNoteEvent = {
            type: 'noteoff',
            channel,
            note: d1,
            velocity: 0,
            deviceName,
          };
          this.messageListeners.forEach((cb) => cb(ev));
        } else if (status === 0xb0) {
          const ev: MidiNoteEvent = {
            type: 'cc',
            channel,
            note: d1,
            velocity: 0,
            ccNumber: d1,
            ccValue: d2 / 127,
            deviceName,
          };
          this.messageListeners.forEach((cb) => cb(ev));
        }
      };
    });
  }

  private refreshDevices(): void {
    const next: DetectedMidiDevice[] = [];
    if (this.access) {
      this.access.inputs.forEach((inp) => {
        const name = inp.name || 'USB MIDI Input';
        const manufacturer = inp.manufacturer || 'Generic';
        next.push({
          id: inp.id,
          name,
          manufacturer,
          state: inp.state === 'connected' ? 'connected' : 'disconnected',
          direction: 'input',
          matchedProfile: matchMidiProfile(name, manufacturer),
        });
      });
      this.access.outputs.forEach((out) => {
        const name = out.name || 'USB MIDI Output';
        const manufacturer = out.manufacturer || 'Generic';
        next.push({
          id: out.id,
          name,
          manufacturer,
          state: out.state === 'connected' ? 'connected' : 'disconnected',
          direction: 'output',
          matchedProfile: matchMidiProfile(name, manufacturer),
        });
      });
    }

    // Merge any native hardware devices not already in the list
    for (const hDev of this.nativeHardwareDevices) {
      if (!next.some((d) => d.name.toLowerCase() === hDev.name.toLowerCase())) {
        next.push(hDev);
      }
    }

    this.devices = next;
    this.devicesListeners.forEach((cb) => cb(next));
  }
}

export const midiManager = new HexaMidiManager();
