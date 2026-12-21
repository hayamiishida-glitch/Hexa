use std::f32::consts::PI;
use std::path::Path;

use crate::model::{
    midi_to_freq, InstrumentKind, InstrumentParams, MasterEffects, MidiNote, Project, Track,
    TrackEffects, TrackType, Waveform,
};

/// Fast deterministic PRNG (xorshift32) for noise bursts without extra crates.
#[derive(Clone)]
pub struct Rng(u32);

impl Rng {
    pub fn new(seed: u32) -> Self {
        Self(seed.max(1))
    }

    #[inline]
    pub fn next_f32(&mut self) -> f32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        (x as f32 / u32::MAX as f32) * 2.0 - 1.0
    }
}

/// Standard RBJ Audio EQ Cookbook Biquad filter.
#[derive(Clone, Default)]
pub struct Biquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    x1: f32,
    x2: f32,
    y1: f32,
    y2: f32,
}

impl Biquad {
    pub fn reset(&mut self) {
        self.x1 = 0.0;
        self.x2 = 0.0;
        self.y1 = 0.0;
        self.y2 = 0.0;
    }

    pub fn set_lowpass(&mut self, sr: f32, freq: f32, q: f32) {
        let f = freq.clamp(40.0, sr * 0.45);
        let q = q.max(0.4);
        let w0 = 2.0 * PI * f / sr;
        let cos = w0.cos();
        let alpha = w0.sin() / (2.0 * q);
        let a0 = 1.0 + alpha;
        self.b0 = ((1.0 - cos) * 0.5) / a0;
        self.b1 = (1.0 - cos) / a0;
        self.b2 = ((1.0 - cos) * 0.5) / a0;
        self.a1 = (-2.0 * cos) / a0;
        self.a2 = (1.0 - alpha) / a0;
    }

    pub fn set_highpass(&mut self, sr: f32, freq: f32, q: f32) {
        let f = freq.clamp(40.0, sr * 0.45);
        let q = q.max(0.4);
        let w0 = 2.0 * PI * f / sr;
        let cos = w0.cos();
        let alpha = w0.sin() / (2.0 * q);
        let a0 = 1.0 + alpha;
        self.b0 = ((1.0 + cos) * 0.5) / a0;
        self.b1 = -(1.0 + cos) / a0;
        self.b2 = ((1.0 + cos) * 0.5) / a0;
        self.a1 = (-2.0 * cos) / a0;
        self.a2 = (1.0 - alpha) / a0;
    }

    pub fn set_lowshelf(&mut self, sr: f32, freq: f32, db: f32) {
        let a = 10.0_f32.powf(db.clamp(-18.0, 18.0) / 40.0);
        let w0 = 2.0 * PI * freq.clamp(30.0, sr * 0.4) / sr;
        let cos = w0.cos();
        let alpha = w0.sin() / 2.0 * 2.0_f32.sqrt();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let a0 = (a + 1.0) + (a - 1.0) * cos + two_sqrt_a_alpha;
        self.b0 = (a * ((a + 1.0) - (a - 1.0) * cos + two_sqrt_a_alpha)) / a0;
        self.b1 = (2.0 * a * ((a - 1.0) - (a + 1.0) * cos)) / a0;
        self.b2 = (a * ((a + 1.0) - (a - 1.0) * cos - two_sqrt_a_alpha)) / a0;
        self.a1 = (-2.0 * ((a - 1.0) + (a + 1.0) * cos)) / a0;
        self.a2 = ((a + 1.0) + (a - 1.0) * cos - two_sqrt_a_alpha) / a0;
    }

    pub fn set_highshelf(&mut self, sr: f32, freq: f32, db: f32) {
        let a = 10.0_f32.powf(db.clamp(-18.0, 18.0) / 40.0);
        let w0 = 2.0 * PI * freq.clamp(200.0, sr * 0.45) / sr;
        let cos = w0.cos();
        let alpha = w0.sin() / 2.0 * 2.0_f32.sqrt();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let a0 = (a + 1.0) - (a - 1.0) * cos + two_sqrt_a_alpha;
        self.b0 = (a * ((a + 1.0) + (a - 1.0) * cos + two_sqrt_a_alpha)) / a0;
        self.b1 = (-2.0 * a * ((a - 1.0) + (a + 1.0) * cos)) / a0;
        self.b2 = (a * ((a + 1.0) + (a - 1.0) * cos - two_sqrt_a_alpha)) / a0;
        self.a1 = (2.0 * ((a - 1.0) - (a + 1.0) * cos)) / a0;
        self.a2 = ((a + 1.0) - (a - 1.0) * cos - two_sqrt_a_alpha) / a0;
    }

    pub fn set_peaking(&mut self, sr: f32, freq: f32, q: f32, db: f32) {
        let a = 10.0_f32.powf(db.clamp(-18.0, 18.0) / 40.0);
        let w0 = 2.0 * PI * freq.clamp(60.0, sr * 0.45) / sr;
        let cos = w0.cos();
        let alpha = w0.sin() / (2.0 * q.max(0.3));
        let a0 = 1.0 + alpha / a;
        self.b0 = (1.0 + alpha * a) / a0;
        self.b1 = (-2.0 * cos) / a0;
        self.b2 = (1.0 - alpha * a) / a0;
        self.a1 = (-2.0 * cos) / a0;
        self.a2 = (1.0 - alpha / a) / a0;
    }

    #[inline]
    pub fn process(&mut self, x: f32) -> f32 {
        let y = self.b0 * x + self.b1 * self.x1 + self.b2 * self.x2
            - self.a1 * self.y1
            - self.a2 * self.y2;
        self.x2 = self.x1;
        self.x1 = x;
        self.y2 = self.y1;
        self.y1 = y;
        y
    }
}

/// Lightweight Schroeder room reverb (4 parallel comb filters + 2 series allpass filters).
pub struct SimpleReverb {
    combs: Vec<(Vec<f32>, usize, f32)>,
    allpasses: Vec<(Vec<f32>, usize)>,
}

impl SimpleReverb {
    pub fn new(sr: f32) -> Self {
        let scale = sr / 44100.0;
        let comb_lens = [1116, 1188, 1277, 1356];
        let ap_lens = [225, 556];
        Self {
            combs: comb_lens
                .iter()
                .map(|&l| (vec![0.0; ((l as f32 * scale) as usize).max(32)], 0, 0.0))
                .collect(),
            allpasses: ap_lens
                .iter()
                .map(|&l| (vec![0.0; ((l as f32 * scale) as usize).max(16)], 0))
                .collect(),
        }
    }

    pub fn process(&mut self, input: f32, decay: f32, mix: f32) -> f32 {
        let fb = (0.55 + (decay / 4.0) * 0.36).clamp(0.4, 0.91);
        let mut sum = 0.0;
        for (buf, idx, lp) in &mut self.combs {
            let y = buf[*idx];
            *lp = y * 0.65 + *lp * 0.35;
            buf[*idx] = input + *lp * fb;
            *idx = (*idx + 1) % buf.len();
            sum += y;
        }
        let mut out = sum * 0.25;
        for (buf, idx) in &mut self.allpasses {
            let buf_out = buf[*idx];
            let g = 0.5;
            let next = out + buf_out * g;
            buf[*idx] = out - buf_out * g;
            *idx = (*idx + 1) % buf.len();
            out = next;
        }
        input * (1.0 - mix * 0.35) + out * mix
    }
}

/// Per-track DSP FX rack (mono-to-stereo via pan).
pub struct TrackFxChain {
    sr: f32,
    eq_low: Biquad,
    eq_mid: Biquad,
    eq_high: Biquad,
    comp_env: f32,
    delay_buf: Vec<f32>,
    delay_pos: usize,
    delay_lp: f32,
    reverb: SimpleReverb,
    last_eq: (f32, f32, f32, bool),
}

impl TrackFxChain {
    pub fn new(sr: f32) -> Self {
        Self {
            sr,
            eq_low: Biquad::default(),
            eq_mid: Biquad::default(),
            eq_high: Biquad::default(),
            comp_env: 0.0,
            delay_buf: vec![0.0; (sr * 1.5) as usize],
            delay_pos: 0,
            delay_lp: 0.0,
            reverb: SimpleReverb::new(sr),
            last_eq: (99.0, 99.0, 99.0, false),
        }
    }

    pub fn update_eq(&mut self, fx: &TrackEffects) {
        let key = (fx.eq.low_db, fx.eq.mid_db, fx.eq.high_db, fx.eq.enabled);
        if key != self.last_eq {
            self.last_eq = key;
            if fx.eq.enabled {
                self.eq_low.set_lowshelf(self.sr, 120.0, fx.eq.low_db);
                self.eq_mid.set_peaking(self.sr, 1000.0, 0.9, fx.eq.mid_db);
                self.eq_high.set_highshelf(self.sr, 6000.0, fx.eq.high_db);
            } else {
                self.eq_low.set_lowshelf(self.sr, 120.0, 0.0);
                self.eq_mid.set_peaking(self.sr, 1000.0, 0.9, 0.0);
                self.eq_high.set_highshelf(self.sr, 6000.0, 0.0);
            }
        }
    }

    pub fn process_sample(&mut self, mut x: f32, fx: &TrackEffects) -> f32 {
        // 1. 3-band EQ
        if fx.eq.enabled {
            x = self.eq_low.process(x);
            x = self.eq_mid.process(x);
            x = self.eq_high.process(x);
        }

        // 2. Soft Drive / Saturation
        if fx.drive.enabled && fx.drive.amount > 0.01 {
            let k = fx.drive.amount * 14.0 + 1.0;
            let wet = (x * k).tanh() / k.tanh().max(0.2);
            x = x * 0.35 + wet * 0.65;
        }

        // 3. Compressor
        if fx.compressor.enabled {
            let abs = x.abs();
            let coeff = if abs > self.comp_env { 0.02 } else { 0.0015 };
            self.comp_env += coeff * (abs - self.comp_env);
            let env_db = 20.0 * self.comp_env.max(1e-5).log10();
            if env_db > fx.compressor.threshold_db {
                let over = env_db - fx.compressor.threshold_db;
                let reduced = over - over / fx.compressor.ratio.max(1.0);
                x *= 10.0_f32.powf(-reduced / 20.0);
            }
            x *= 10.0_f32.powf(fx.compressor.makeup_db / 20.0);
        }

        // 4. Filtered Echo Delay
        if fx.delay.enabled && fx.delay.mix > 0.005 {
            let d_samples = ((fx.delay.time_sec.clamp(0.04, 1.4) * self.sr) as usize)
                .min(self.delay_buf.len() - 1);
            let read_idx = (self.delay_pos + self.delay_buf.len() - d_samples) % self.delay_buf.len();
            let delayed = self.delay_buf[read_idx];
            self.delay_lp = delayed * 0.65 + self.delay_lp * 0.35;
            self.delay_buf[self.delay_pos] = x + self.delay_lp * fx.delay.feedback.clamp(0.0, 0.84);
            self.delay_pos = (self.delay_pos + 1) % self.delay_buf.len();
            x += delayed * fx.delay.mix.clamp(0.0, 1.0);
        }

        // 5. Room Reverb
        if fx.reverb.enabled && fx.reverb.mix > 0.005 {
            x = self.reverb.process(x, fx.reverb.decay, fx.reverb.mix.clamp(0.0, 0.9));
        }

        x
    }
}

/// Master Bus stereo processor (EQ + Glue Compressor/Limiter + subtle reverb).
pub struct MasterFxChain {
    sr: f32,
    eq_l: [Biquad; 3],
    eq_r: [Biquad; 3],
    comp_env: f32,
    reverb_l: SimpleReverb,
    reverb_r: SimpleReverb,
    last_eq: (f32, f32, f32, bool),
}

impl MasterFxChain {
    pub fn new(sr: f32) -> Self {
        Self {
            sr,
            eq_l: [Biquad::default(), Biquad::default(), Biquad::default()],
            eq_r: [Biquad::default(), Biquad::default(), Biquad::default()],
            comp_env: 0.0,
            reverb_l: SimpleReverb::new(sr),
            reverb_r: SimpleReverb::new(sr),
            last_eq: (99.0, 99.0, 99.0, false),
        }
    }

    pub fn update_eq(&mut self, m: &MasterEffects) {
        let key = (m.eq.low_db, m.eq.mid_db, m.eq.high_db, m.eq.enabled);
        if key != self.last_eq {
            self.last_eq = key;
            let (l, mid, h) = if m.eq.enabled {
                (m.eq.low_db, m.eq.mid_db, m.eq.high_db)
            } else {
                (0.0, 0.0, 0.0)
            };
            self.eq_l[0].set_lowshelf(self.sr, 110.0, l);
            self.eq_l[1].set_peaking(self.sr, 1000.0, 0.85, mid);
            self.eq_l[2].set_highshelf(self.sr, 6500.0, h);
            self.eq_r[0].set_lowshelf(self.sr, 110.0, l);
            self.eq_r[1].set_peaking(self.sr, 1000.0, 0.85, mid);
            self.eq_r[2].set_highshelf(self.sr, 6500.0, h);
        }
    }

    pub fn process_stereo(&mut self, mut l: f32, mut r: f32, m: &MasterEffects) -> (f32, f32) {
        if m.eq.enabled {
            for f in &mut self.eq_l {
                l = f.process(l);
            }
            for f in &mut self.eq_r {
                r = f.process(r);
            }
        }
        if m.reverb.enabled && m.reverb.mix > 0.005 {
            l = self.reverb_l.process(l, m.reverb.decay, m.reverb.mix);
            r = self.reverb_r.process(r, m.reverb.decay, m.reverb.mix);
        }
        if m.compressor.enabled {
            let peak = l.abs().max(r.abs());
            let coeff = if peak > self.comp_env { 0.05 } else { 0.001 };
            self.comp_env += coeff * (peak - self.comp_env);
            let env_db = 20.0 * self.comp_env.max(1e-5).log10();
            if env_db > m.compressor.threshold_db {
                let over = env_db - m.compressor.threshold_db;
                let reduced = over - over / m.compressor.ratio.max(1.0);
                let g = 10.0_f32.powf(-reduced / 20.0);
                l *= g;
                r *= g;
            }
        }
        l = (l * m.volume).clamp(-1.0, 1.0);
        r = (r * m.volume).clamp(-1.0, 1.0);
        (l, r)
    }
}

#[inline]
fn osc_sample(wave: Waveform, phase: f32) -> f32 {
    let p = phase.fract();
    match wave {
        Waveform::Sine => (p * 2.0 * PI).sin(),
        Waveform::Triangle => 4.0 * (p - (p + 0.5).floor()).abs() - 1.0,
        Waveform::Square => {
            if p < 0.5 {
                0.85
            } else {
                -0.85
            }
        }
        Waveform::Sawtooth => 2.0 * p - 1.0,
    }
}

/// A single active synth or drum voice.
pub struct Voice {
    pub active: bool,
    pub track_id: u64,
    pub pitch: u8,
    pub kind: InstrumentKind,
    pub params: InstrumentParams,
    pub velocity: f32,
    pub age_sec: f32,
    pub release_start: Option<f32>,
    phase1: f32,
    phase2: f32,
    sub_phase: f32,
    filter: Biquad,
    rng: Rng,
    last_env: f32,
}

impl Voice {
    pub fn trigger(track_id: u64, params: InstrumentParams, pitch: u8, velocity: f32, seed: u32) -> Self {
        Self {
            active: true,
            track_id,
            pitch,
            kind: params.kind,
            params,
            velocity: velocity.clamp(0.05, 1.0),
            age_sec: 0.0,
            release_start: None,
            phase1: 0.0,
            phase2: 0.0,
            sub_phase: 0.0,
            filter: Biquad::default(),
            rng: Rng::new(seed ^ (pitch as u32 * 2654435761)),
            last_env: 0.0,
        }
    }

    pub fn release(&mut self) {
        if self.release_start.is_none() {
            self.release_start = Some(self.age_sec);
        }
    }

    pub fn next_sample(&mut self, sr: f32) -> f32 {
        if !self.active {
            return 0.0;
        }
        let dt = 1.0 / sr;
        let t = self.age_sec;
        self.age_sec += dt;

        if self.kind == InstrumentKind::DrumKit {
            return self.next_drum_sample(sr, t);
        }

        let a = self.params.attack.max(0.002);
        let d = self.params.decay.max(0.015);
        let s = self.params.sustain.clamp(0.001, 1.0);
        let r = self.params.release.max(0.02);

        let env = if let Some(rel_t) = self.release_start {
            let elapsed = t - rel_t;
            if elapsed >= r {
                self.active = false;
                return 0.0;
            }
            self.last_env * (1.0 - elapsed / r).powf(2.0)
        } else {
            let e = if t < a {
                t / a
            } else if t < a + d {
                1.0 - (1.0 - s) * ((t - a) / d)
            } else {
                s
            };
            self.last_env = e;
            e
        };

        let freq = midi_to_freq(self.pitch);
        let sample = match self.kind {
            InstrumentKind::ElectricPiano => {
                let mod_env = (-t * 6.5).exp();
                let fm_index = (0.4 + self.params.tone * 2.2) * self.velocity * mod_env;
                let modulator = (self.phase2 * 2.0 * PI).sin() * fm_index;
                let carrier = (self.phase1 * 2.0 * PI + modulator).sin();
                let body = (self.sub_phase * 2.0 * PI).sin() * 0.14;
                self.phase1 += freq * dt;
                self.phase2 += freq * 2.0 * dt;
                self.sub_phase += freq * 0.5 * dt;
                (carrier + body) * 0.34
            }
            InstrumentKind::BassSynth => {
                let main = osc_sample(self.params.waveform, self.phase1);
                let sub = (self.sub_phase * 2.0 * PI).sin() * (0.3 + self.params.tone * 0.35);
                self.phase1 += freq * dt;
                self.sub_phase += freq * 0.5 * dt;
                (main + sub) * 0.36
            }
            _ => {
                let detune_ratio = 2.0_f32.powf(self.params.detune / 1200.0);
                let w2 = if self.kind == InstrumentKind::WarmPad {
                    Waveform::Triangle
                } else {
                    self.params.waveform
                };
                let o1 = osc_sample(self.params.waveform, self.phase1);
                let o2 = osc_sample(w2, self.phase2);
                self.phase1 += (freq / detune_ratio.sqrt()) * dt;
                self.phase2 += (freq * detune_ratio.sqrt()) * dt;
                (o1 + o2) * (if self.kind == InstrumentKind::WarmPad { 0.18 } else { 0.22 })
            }
        };

        // Light periodic filter update (low CPU overhead)
        let cutoff = match self.kind {
            InstrumentKind::BassSynth => {
                let sweep = (-t / d.max(0.08)).exp();
                (self.params.cutoff * (0.65 + 2.0 * sweep)).clamp(90.0, sr * 0.42)
            }
            _ => self.params.cutoff.clamp(120.0, sr * 0.42),
        };
        if (t * sr) as u32 % 16 == 0 {
            self.filter.set_lowpass(sr, cutoff, self.params.resonance.max(0.5));
        }

        self.filter.process(sample) * env * self.velocity
    }

    fn next_drum_sample(&mut self, sr: f32, t: f32) -> f32 {
        let dt = 1.0 / sr;
        let tone = 0.8 + self.params.tone * 0.45;
        let decay_scale = 0.55 + self.params.decay * 1.4;
        let v = self.velocity;

        match self.pitch {
            36 => {
                // Kick
                let dur = 0.36 * decay_scale;
                if t > dur {
                    self.active = false;
                    return 0.0;
                }
                let freq = 42.0 + (145.0 * tone - 42.0) * (-t * 24.0).exp();
                self.phase1 += freq * dt;
                let body = (self.phase1 * 2.0 * PI).sin() * (-t * 9.5 / decay_scale).exp();
                let click = self.rng.next_f32() * (-t * 140.0).exp() * 0.2;
                (body * 0.85 + click) * v
            }
            38 => {
                // Snare
                let dur = 0.22 * decay_scale;
                if t > dur {
                    self.active = false;
                    return 0.0;
                }
                let freq = 115.0 + (210.0 * tone - 115.0) * (-t * 32.0).exp();
                self.phase1 += freq * dt;
                let body = osc_sample(Waveform::Triangle, self.phase1) * (-t * 22.0).exp() * 0.5;
                let snap = self.rng.next_f32() * (-t * 18.0 / decay_scale).exp() * 0.58;
                (body + snap) * v
            }
            39 => {
                // Clap (triple micro-burst)
                let dur = 0.22 * decay_scale;
                if t > dur {
                    self.active = false;
                    return 0.0;
                }
                let burst = if t < 0.011 {
                    1.0
                } else if t < 0.022 {
                    0.8
                } else {
                    (-((t - 0.022) * 18.0 / decay_scale)).exp()
                };
                self.rng.next_f32() * burst * 0.48 * v
            }
            42 => {
                // Closed Hat
                let dur = 0.07 * decay_scale;
                if t > dur {
                    self.active = false;
                    return 0.0;
                }
                self.filter.set_highpass(sr, 6800.0 * tone, 0.7);
                self.filter.process(self.rng.next_f32()) * (-t * 48.0 / decay_scale).exp() * 0.35 * v
            }
            46 => {
                // Open Hat
                let dur = 0.34 * decay_scale;
                if t > dur {
                    self.active = false;
                    return 0.0;
                }
                self.filter.set_highpass(sr, 6200.0 * tone, 0.7);
                self.filter.process(self.rng.next_f32()) * (-t * 9.0 / decay_scale).exp() * 0.35 * v
            }
            45 | 48 => {
                // Toms
                let dur = 0.28 * decay_scale;
                if t > dur {
                    self.active = false;
                    return 0.0;
                }
                let base = if self.pitch == 45 { 115.0 } else { 165.0 };
                let freq = base * 0.72 + base * 0.7 * (-t * 14.0).exp() * tone;
                self.phase1 += freq * dt;
                (self.phase1 * 2.0 * PI).sin() * (-t * 11.0 / decay_scale).exp() * 0.65 * v
            }
            _ => {
                // Ride / Perc
                let dur = 0.42 * decay_scale;
                if t > dur {
                    self.active = false;
                    return 0.0;
                }
                self.filter.set_highpass(sr, 7800.0 * tone, 0.8);
                self.filter.process(self.rng.next_f32()) * (-t * 7.0 / decay_scale).exp() * 0.25 * v
            }
        }
    }
}

/// Offline stereo 16-bit PCM WAV renderer using the exact same DSP graph.
pub fn export_project_to_wav(
    project: &Project,
    range_start_beat: f32,
    range_end_beat: f32,
    output_path: &Path,
) -> Result<usize, String> {
    let sr = 44100_u32;
    let sr_f = sr as f32;
    let duration_beats = (range_end_beat - range_start_beat).max(1.0);
    let tail_sec = 2.0_f32;
    let total_sec = (duration_beats * 60.0 / project.bpm.max(20.0)) + tail_sec;
    let total_frames = (total_sec * sr_f) as usize;

    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: sr,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut writer = hound::WavWriter::create(output_path, spec).map_err(|e| e.to_string())?;

    let any_solo = project.tracks.iter().any(|t| t.solo);
    let mut fx_chains: Vec<TrackFxChain> = project.tracks.iter().map(|_| TrackFxChain::new(sr_f)).collect();
    let mut master_fx = MasterFxChain::new(sr_f);
    master_fx.update_eq(&project.master);
    for (i, t) in project.tracks.iter().enumerate() {
        fx_chains[i].update_eq(&t.effects);
    }

    // Pre-schedule note events
    struct ScheduledNote {
        track_idx: usize,
        pitch: u8,
        start_frame: usize,
        end_frame: usize,
        velocity: f32,
    }
    let mut events: Vec<ScheduledNote> = Vec::new();
    for (t_idx, tr) in project.tracks.iter().enumerate() {
        if tr.muted || (any_solo && !tr.solo) || tr.track_type == TrackType::Audio {
            continue;
        }
        for clip in &tr.clips {
            let clip_end = clip.start_beat + clip.duration_beats;
            if clip_end <= range_start_beat || clip.start_beat >= range_end_beat {
                continue;
            }
            for n in &clip.notes {
                let abs_start = clip.start_beat + n.start_beat;
                if abs_start < range_start_beat || abs_start >= range_end_beat.min(clip_end) {
                    continue;
                }
                let start_sec = (abs_start - range_start_beat) * 60.0 / project.bpm.max(20.0);
                let dur_beats = n.duration_beats.min(clip_end - abs_start).max(0.05);
                let dur_sec = dur_beats * 60.0 / project.bpm.max(20.0);
                events.push(ScheduledNote {
                    track_idx: t_idx,
                    pitch: n.pitch,
                    start_frame: (start_sec * sr_f) as usize,
                    end_frame: ((start_sec + dur_sec) * sr_f) as usize,
                    velocity: n.velocity,
                });
            }
        }
    }
    events.sort_by_key(|e| e.start_frame);

    let mut active_voices: Vec<(usize, usize, Voice)> = Vec::new(); // (track_idx, end_frame, voice)
    let mut ev_cursor = 0_usize;

    for frame in 0..total_frames {
        while ev_cursor < events.len() && events[ev_cursor].start_frame <= frame {
            let ev = &events[ev_cursor];
            let tr = &project.tracks[ev.track_idx];
            active_voices.push((
                ev.track_idx,
                ev.end_frame,
                Voice::trigger(tr.id, tr.instrument.clone(), ev.pitch, ev.velocity, frame as u32 + 17),
            ));
            ev_cursor += 1;
        }

        let mut track_sum = vec![0.0_f32; project.tracks.len()];
        for (t_idx, end_f, voice) in &mut active_voices {
            if frame >= *end_f && voice.release_start.is_none() {
                voice.release();
            }
            track_sum[*t_idx] += voice.next_sample(sr_f);
        }
        active_voices.retain(|(_, _, v)| v.active);

        let cur_beat = range_start_beat + (frame as f32 / sr_f) * project.bpm / 60.0;
        let mut mix_l = 0.0_f32;
        let mut mix_r = 0.0_f32;

        for (t_idx, tr) in project.tracks.iter().enumerate() {
            if tr.muted || (any_solo && !tr.solo) {
                continue;
            }
            let mut s = track_sum[t_idx];
            if tr.track_type == TrackType::Audio {
                for clip in &tr.clips {
                    let clip_end = clip.start_beat + clip.duration_beats;
                    if cur_beat >= clip.start_beat && cur_beat < clip_end && !clip.audio_samples.is_empty() {
                        let local_sec = (cur_beat - clip.start_beat) * 60.0 / project.bpm.max(20.0);
                        let src_sr = if clip.audio_sample_rate > 0 { clip.audio_sample_rate as f32 } else { sr_f };
                        let src_idx = (local_sec * src_sr) as usize;
                        if src_idx < clip.audio_samples.len() {
                            s += clip.audio_samples[src_idx] * clip.gain;
                        }
                    }
                }
            }
            s = fx_chains[t_idx].process_sample(s, &tr.effects) * tr.volume;
            let pan = (tr.pan + 1.0) * 0.5;
            mix_l += s * (1.0 - pan).sqrt();
            mix_r += s * pan.sqrt();
        }

        let (out_l, out_r) = master_fx.process_stereo(mix_l, mix_r, &project.master);
        writer
            .write_sample((out_l * 32767.0) as i16)
            .map_err(|e| e.to_string())?;
        writer
            .write_sample((out_r * 32767.0) as i16)
            .map_err(|e| e.to_string())?;
    }

    writer.finalize().map_err(|e| e.to_string())?;
    Ok(total_frames)
}

/// Load a mono/stereo WAV file into mono f32 samples for timeline playback.
pub fn load_wav_file(path: &Path) -> Result<(Vec<f32>, u32), String> {
    let mut reader = hound::WavReader::open(path).map_err(|e| e.to_string())?;
    let spec = reader.spec();
    let channels = spec.channels.max(1) as usize;
    let raw: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => reader
            .samples::<f32>()
            .filter_map(Result::ok)
            .collect(),
        hound::SampleFormat::Int => {
            let max = (1_i64 << (spec.bits_per_sample.saturating_sub(1))) as f32;
            reader
                .samples::<i32>()
                .filter_map(Result::ok)
                .map(|s| s as f32 / max.max(1.0))
                .collect()
        }
    };
    let mut mono = Vec::with_capacity(raw.len() / channels);
    for chunk in raw.chunks(channels) {
        let sum: f32 = chunk.iter().copied().sum();
        mono.push(sum / chunk.len() as f32);
    }
    Ok((mono, spec.sample_rate))
}

/// Parsed Standard MIDI File payload ready to populate a timeline MIDI clip.
pub struct ParsedMidi {
    pub name: String,
    pub notes: Vec<MidiNote>,
    pub duration_beats: f32,
}

fn read_be_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice: [u8; 2] = bytes.get(offset..offset + 2)?.try_into().ok()?;
    Some(u16::from_be_bytes(slice))
}

fn read_be_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(offset..offset + 4)?.try_into().ok()?;
    Some(u32::from_be_bytes(slice))
}

fn read_var_len(bytes: &[u8], pos: &mut usize, end: usize) -> u32 {
    let mut value = 0_u32;
    for _ in 0..4 {
        if *pos >= end {
            break;
        }
        let b = bytes[*pos];
        *pos += 1;
        value = (value << 7) | u32::from(b & 0x7f);
        if (b & 0x80) == 0 {
            break;
        }
    }
    value
}

/// Minimal pure-Rust Standard MIDI File (SMF Format 0 & 1) parser.
pub fn parse_midi_file(path: &Path, start_note_id: &mut u64) -> Result<ParsedMidi, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    parse_midi_bytes(
        &bytes,
        path.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("MIDI Clip"),
        start_note_id,
    )
}

/// Parse raw SMF bytes into timeline `MidiNote`s.
pub fn parse_midi_bytes(
    bytes: &[u8],
    fallback_name: &str,
    next_note_id: &mut u64,
) -> Result<ParsedMidi, String> {
    if bytes.len() < 14 || &bytes[0..4] != b"MThd" {
        return Err("Not a valid Standard MIDI File (missing MThd header).".into());
    }
    let header_len = read_be_u32(bytes, 4).ok_or("Truncated MIDI header")? as usize;
    let num_tracks = read_be_u16(bytes, 10).ok_or("Truncated MIDI track count")? as usize;
    let division = read_be_u16(bytes, 12).ok_or("Truncated MIDI division")?;

    let ticks_per_quarter = if (division & 0x8000) == 0 && division > 0 {
        f32::from(division)
    } else {
        let frames = (256 - ((division >> 8) & 0xff)) as f32;
        let subframes = (division & 0xff) as f32;
        (frames * subframes * 0.5).max(1.0)
    };

    let mut offset = 8_usize.saturating_add(header_len);
    let mut notes = Vec::<MidiNote>::new();

    for _ in 0..num_tracks {
        if offset + 8 > bytes.len() {
            break;
        }
        let chunk_id = &bytes[offset..offset + 4];
        let chunk_len = read_be_u32(bytes, offset + 4).unwrap_or(0) as usize;
        let chunk_start = offset + 8;
        let chunk_end = (chunk_start + chunk_len).min(bytes.len());
        offset = chunk_end;

        if chunk_id != b"MTrk" {
            continue;
        }

        let mut pos = chunk_start;
        let mut tick = 0_u32;
        let mut running_status = 0_u8;
        let mut active: std::collections::HashMap<(u8, u8), Vec<(u32, u8)>> =
            std::collections::HashMap::new();

        while pos < chunk_end {
            tick = tick.saturating_add(read_var_len(bytes, &mut pos, chunk_end));
            if pos >= chunk_end {
                break;
            }

            let mut status = bytes[pos];
            if status < 0x80 {
                if running_status == 0 {
                    pos += 1;
                    continue;
                }
                status = running_status;
            } else {
                pos += 1;
                if status < 0xf0 {
                    running_status = status;
                }
            }

            if status == 0xff {
                if pos >= chunk_end {
                    break;
                }
                let meta_type = bytes[pos];
                pos += 1;
                let meta_len = read_var_len(bytes, &mut pos, chunk_end) as usize;
                let data_end = (pos + meta_len).min(chunk_end);
                pos = data_end;
                if meta_type == 0x2f {
                    break;
                }
                continue;
            }

            if status == 0xf0 || status == 0xf7 {
                let len = read_var_len(bytes, &mut pos, chunk_end) as usize;
                pos = (pos + len).min(chunk_end);
                running_status = 0;
                continue;
            }

            let cmd = status & 0xf0;
            let ch = status & 0x0f;
            if cmd == 0xc0 || cmd == 0xd0 {
                pos = (pos + 1).min(chunk_end);
                continue;
            }

            if matches!(cmd, 0x80 | 0x90 | 0xa0 | 0xb0 | 0xe0) {
                if pos + 1 >= chunk_end {
                    break;
                }
                let d1 = bytes[pos];
                let d2 = bytes[pos + 1];
                pos += 2;

                if cmd == 0x90 && d2 > 0 {
                    active.entry((ch, d1)).or_default().push((tick, d2));
                } else if cmd == 0x80 || (cmd == 0x90 && d2 == 0) {
                    if let Some(stack) = active.get_mut(&(ch, d1)) {
                        if !stack.is_empty() {
                            let (start_tick, vel) = stack.remove(0);
                            *next_note_id += 1;
                            notes.push(MidiNote {
                                id: *next_note_id,
                                pitch: d1.min(127),
                                start_beat: start_tick as f32 / ticks_per_quarter,
                                duration_beats: ((tick.saturating_sub(start_tick)) as f32
                                    / ticks_per_quarter)
                                    .max(0.0625),
                                velocity: (f32::from(vel) / 127.0).clamp(0.08, 1.0),
                            });
                        }
                    }
                }
            }
        }

        for ((_, pitch), stack) in active {
            for (start_tick, vel) in stack {
                *next_note_id += 1;
                notes.push(MidiNote {
                    id: *next_note_id,
                    pitch: pitch.min(127),
                    start_beat: start_tick as f32 / ticks_per_quarter,
                    duration_beats: ((tick.saturating_sub(start_tick)) as f32
                        / ticks_per_quarter)
                        .max(0.25),
                    velocity: (f32::from(vel) / 127.0).clamp(0.08, 1.0),
                });
            }
        }
    }

    notes.sort_by(|a, b| {
        a.start_beat
            .total_cmp(&b.start_beat)
            .then_with(|| a.pitch.cmp(&b.pitch))
    });
    let max_end = notes
        .iter()
        .map(|n| n.start_beat + n.duration_beats)
        .fold(1.0_f32, f32::max);

    Ok(ParsedMidi {
        name: fallback_name.to_string(),
        notes,
        duration_beats: max_end,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_single_note_smf() {
        // Minimal Format 0 SMF: 480 PPQ, 1 note C4 for 1 beat
        let smf: &[u8] = &[
            b'M', b'T', b'h', b'd', 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xE0,
            b'M', b'T', b'r', b'k', 0, 0, 0, 13,
            0x00, 0x90, 60, 100,
            0x83, 0x60, 0x80, 60, 0,
            0x00, 0xFF, 0x2F, 0x00,
        ];
        let mut next_id = 1;
        let parsed = parse_midi_bytes(smf, "TestClip", &mut next_id).expect("valid SMF");
        assert_eq!(parsed.notes.len(), 1);
        assert_eq!(parsed.notes[0].pitch, 60);
        assert!((parsed.notes[0].duration_beats - 1.0).abs() < 0.01);
    }
}

