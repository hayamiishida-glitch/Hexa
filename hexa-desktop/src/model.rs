use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TrackType {
    Midi,
    Drum,
    Audio,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum InstrumentKind {
    PolySynth,
    ElectricPiano,
    BassSynth,
    WarmPad,
    DrumKit,
}

impl InstrumentKind {
    pub fn label(self) -> &'static str {
        match self {
            InstrumentKind::PolySynth => "Poly Synth",
            InstrumentKind::ElectricPiano => "Electric Piano",
            InstrumentKind::BassSynth => "Bass Synth",
            InstrumentKind::WarmPad => "Warm Pad",
            InstrumentKind::DrumKit => "Drum Kit",
        }
    }

    pub const ALL: [InstrumentKind; 5] = [
        InstrumentKind::PolySynth,
        InstrumentKind::ElectricPiano,
        InstrumentKind::BassSynth,
        InstrumentKind::WarmPad,
        InstrumentKind::DrumKit,
    ];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Waveform {
    Sawtooth,
    Square,
    Triangle,
    Sine,
}

impl Waveform {
    pub fn label(self) -> &'static str {
        match self {
            Waveform::Sawtooth => "Saw",
            Waveform::Square => "Sqr",
            Waveform::Triangle => "Tri",
            Waveform::Sine => "Sin",
        }
    }

    pub const ALL: [Waveform; 4] = [
        Waveform::Sawtooth,
        Waveform::Square,
        Waveform::Triangle,
        Waveform::Sine,
    ];
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstrumentParams {
    pub kind: InstrumentKind,
    pub preset_name: String,
    pub waveform: Waveform,
    pub attack: f32,
    pub decay: f32,
    pub sustain: f32,
    pub release: f32,
    pub cutoff: f32,
    pub resonance: f32,
    pub detune: f32,
    pub drive: f32,
    pub tone: f32,
}

impl InstrumentParams {
    pub fn default_for(kind: InstrumentKind) -> Self {
        match kind {
            InstrumentKind::PolySynth => Self {
                kind,
                preset_name: "Glass Keys".into(),
                waveform: Waveform::Sawtooth,
                attack: 0.012,
                decay: 0.28,
                sustain: 0.42,
                release: 0.45,
                cutoff: 2400.0,
                resonance: 1.6,
                detune: 10.0,
                drive: 0.08,
                tone: 0.5,
            },
            InstrumentKind::ElectricPiano => Self {
                kind,
                preset_name: "Warm Tine".into(),
                waveform: Waveform::Sine,
                attack: 0.005,
                decay: 0.55,
                sustain: 0.25,
                release: 0.55,
                cutoff: 3200.0,
                resonance: 0.8,
                detune: 4.0,
                drive: 0.06,
                tone: 0.45,
            },
            InstrumentKind::BassSynth => Self {
                kind,
                preset_name: "Sub Punch".into(),
                waveform: Waveform::Sawtooth,
                attack: 0.005,
                decay: 0.22,
                sustain: 0.45,
                release: 0.18,
                cutoff: 680.0,
                resonance: 2.2,
                detune: 4.0,
                drive: 0.18,
                tone: 0.65,
            },
            InstrumentKind::WarmPad => Self {
                kind,
                preset_name: "Horizon Pad".into(),
                waveform: Waveform::Sawtooth,
                attack: 0.38,
                decay: 0.6,
                sustain: 0.72,
                release: 1.15,
                cutoff: 1350.0,
                resonance: 1.2,
                detune: 16.0,
                drive: 0.02,
                tone: 0.4,
            },
            InstrumentKind::DrumKit => Self {
                kind,
                preset_name: "Tight Studio".into(),
                waveform: Waveform::Sine,
                attack: 0.001,
                decay: 0.28,
                sustain: 0.0,
                release: 0.15,
                cutoff: 9000.0,
                resonance: 0.8,
                detune: 0.0,
                drive: 0.12,
                tone: 0.5,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EqEffect {
    pub enabled: bool,
    pub low_db: f32,
    pub mid_db: f32,
    pub high_db: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveEffect {
    pub enabled: bool,
    pub amount: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompressorEffect {
    pub enabled: bool,
    pub threshold_db: f32,
    pub ratio: f32,
    pub makeup_db: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DelayEffect {
    pub enabled: bool,
    pub time_sec: f32,
    pub feedback: f32,
    pub mix: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReverbEffect {
    pub enabled: bool,
    pub decay: f32,
    pub mix: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackEffects {
    pub eq: EqEffect,
    pub drive: DriveEffect,
    pub compressor: CompressorEffect,
    pub delay: DelayEffect,
    pub reverb: ReverbEffect,
}

impl Default for TrackEffects {
    fn default() -> Self {
        Self {
            eq: EqEffect {
                enabled: true,
                low_db: 0.0,
                mid_db: 0.0,
                high_db: 0.0,
            },
            drive: DriveEffect {
                enabled: false,
                amount: 0.2,
            },
            compressor: CompressorEffect {
                enabled: false,
                threshold_db: -18.0,
                ratio: 3.0,
                makeup_db: 2.0,
            },
            delay: DelayEffect {
                enabled: false,
                time_sec: 0.375,
                feedback: 0.32,
                mix: 0.2,
            },
            reverb: ReverbEffect {
                enabled: false,
                decay: 1.8,
                mix: 0.22,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MasterEffects {
    pub eq: EqEffect,
    pub compressor: CompressorEffect,
    pub reverb: ReverbEffect,
    pub volume: f32,
}

impl Default for MasterEffects {
    fn default() -> Self {
        Self {
            eq: EqEffect {
                enabled: true,
                low_db: 0.0,
                mid_db: 0.0,
                high_db: 0.0,
            },
            compressor: CompressorEffect {
                enabled: true,
                threshold_db: -12.0,
                ratio: 2.5,
                makeup_db: 1.0,
            },
            reverb: ReverbEffect {
                enabled: false,
                decay: 1.6,
                mix: 0.08,
            },
            volume: 0.88,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MidiNote {
    pub id: u64,
    pub pitch: u8,
    pub start_beat: f32,
    pub duration_beats: f32,
    pub velocity: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimelineClip {
    pub id: u64,
    pub name: String,
    pub clip_type: TrackType,
    pub start_beat: f32,
    pub duration_beats: f32,
    pub notes: Vec<MidiNote>,
    #[serde(default)]
    pub audio_samples: Vec<f32>,
    #[serde(default)]
    pub audio_sample_rate: u32,
    #[serde(default)]
    pub peaks: Vec<f32>,
    #[serde(default = "default_gain")]
    pub gain: f32,
}

fn default_gain() -> f32 {
    1.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackSend {
    pub enabled: bool,
    pub amount: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackSends {
    pub reverb: TrackSend,
    pub delay: TrackSend,
}

impl Default for TrackSends {
    fn default() -> Self {
        Self {
            reverb: TrackSend {
                enabled: false,
                amount: 0.35,
            },
            delay: TrackSend {
                enabled: false,
                amount: 0.25,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SendBusReverb {
    pub enabled: bool,
    pub decay: f32,
    pub level: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SendBusDelay {
    pub enabled: bool,
    pub time_sec: f32,
    pub feedback: f32,
    pub level: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SendBuses {
    pub reverb: SendBusReverb,
    pub delay: SendBusDelay,
}

impl Default for SendBuses {
    fn default() -> Self {
        Self {
            reverb: SendBusReverb {
                enabled: true,
                decay: 2.4,
                level: 0.72,
            },
            delay: SendBusDelay {
                enabled: true,
                time_sec: 0.375,
                feedback: 0.38,
                level: 0.65,
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum ScaleId {
    #[default]
    Major,
    Minor,
    HarmonicMinor,
    Dorian,
    Mixolydian,
    PentatonicMajor,
    PentatonicMinor,
    Chromatic,
}

impl ScaleId {
    pub fn short(self) -> &'static str {
        match self {
            ScaleId::Major => "Maj",
            ScaleId::Minor => "min",
            ScaleId::HarmonicMinor => "Hmin",
            ScaleId::Dorian => "Dor",
            ScaleId::Mixolydian => "Mix",
            ScaleId::PentatonicMajor => "PMaj",
            ScaleId::PentatonicMinor => "Pmin",
            ScaleId::Chromatic => "Chr",
        }
    }

    pub fn intervals(self) -> &'static [u8] {
        match self {
            ScaleId::Major => &[0, 2, 4, 5, 7, 9, 11],
            ScaleId::Minor => &[0, 2, 3, 5, 7, 8, 10],
            ScaleId::HarmonicMinor => &[0, 2, 3, 5, 7, 8, 11],
            ScaleId::Dorian => &[0, 2, 3, 5, 7, 9, 10],
            ScaleId::Mixolydian => &[0, 2, 4, 5, 7, 9, 10],
            ScaleId::PentatonicMajor => &[0, 2, 4, 7, 9],
            ScaleId::PentatonicMinor => &[0, 3, 5, 7, 10],
            ScaleId::Chromatic => &[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KeyChangeMarker {
    pub id: u64,
    pub beat: f32,
    pub root: u8,
    pub scale: ScaleId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AutomationParamId {
    Volume,
    Pan,
    Cutoff,
    ReverbSend,
    DelaySend,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutomationPoint {
    pub id: u64,
    pub beat: f32,
    pub value: f32, // normalized 0..1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutomationLane {
    pub id: u64,
    pub param: AutomationParamId,
    pub enabled: bool,
    pub points: Vec<AutomationPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Track {
    pub id: u64,
    pub name: String,
    pub track_type: TrackType,
    pub color: [u8; 3],
    pub volume: f32,
    pub pan: f32,
    pub muted: bool,
    pub solo: bool,
    pub armed: bool,
    pub instrument: InstrumentParams,
    pub effects: TrackEffects,
    #[serde(default)]
    pub sends: TrackSends,
    #[serde(default)]
    pub automation: Vec<AutomationLane>,
    pub clips: Vec<TimelineClip>,
}

fn default_key_root_f() -> u8 { 5 }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub name: String,
    pub bpm: f32,
    pub beats_per_bar: u8,
    #[serde(default)]
    pub key_root: u8,
    #[serde(default)]
    pub scale_id: ScaleId,
    #[serde(default)]
    pub key_changes: Vec<KeyChangeMarker>,
    pub total_bars: u32,
    pub loop_enabled: bool,
    pub loop_start_beat: f32,
    pub loop_end_beat: f32,
    pub tracks: Vec<Track>,
    pub master: MasterEffects,
    #[serde(default)]
    pub sends: SendBuses,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ThemeId {
    Graphite,
    StudioLight,
    WarmAnalog,
    NordicSlate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AccentId {
    Cyan,
    Amber,
    Emerald,
    Coral,
    Violet,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DensityId {
    Compact,
    Standard,
    Spacious,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DockTab {
    Editor,
    Instrument,
    Effects,
    Mixer,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Preferences {
    pub theme: ThemeId,
    pub accent: AccentId,
    pub density: DensityId,
    pub show_bottom_dock: bool,
    pub bottom_dock_height: f32,
    pub zoom_x: f32,
    pub snap_beats: f32,
    pub metronome_enabled: bool,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            theme: ThemeId::Graphite,
            accent: AccentId::Cyan,
            density: DensityId::Standard,
            show_bottom_dock: true,
            bottom_dock_height: 270.0,
            zoom_x: 56.0,
            snap_beats: 0.5,
            metronome_enabled: false,
        }
    }
}

pub struct DrumLane {
    pub pitch: u8,
    pub name: &'static str,
    pub short: &'static str,
}

pub const DRUM_LANES: [DrumLane; 8] = [
    DrumLane { pitch: 36, name: "Kick", short: "KCK" },
    DrumLane { pitch: 38, name: "Snare", short: "SNR" },
    DrumLane { pitch: 39, name: "Clap", short: "CLP" },
    DrumLane { pitch: 42, name: "Closed Hat", short: "CHH" },
    DrumLane { pitch: 46, name: "Open Hat", short: "OHH" },
    DrumLane { pitch: 45, name: "Low Tom", short: "LTM" },
    DrumLane { pitch: 48, name: "Mid Tom", short: "MTM" },
    DrumLane { pitch: 51, name: "Ride", short: "RDE" },
];

pub const TRACK_COLORS: [[u8; 3]; 8] = [
    [50, 168, 194],
    [52, 179, 126],
    [224, 159, 62],
    [224, 106, 90],
    [139, 123, 232],
    [91, 138, 240],
    [212, 117, 162],
    [122, 168, 77],
];

pub fn midi_to_freq(midi: u8) -> f32 {
    440.0 * 2.0_f32.powf((midi as f32 - 69.0) / 12.0)
}

pub fn midi_to_name(midi: u8) -> String {
    const NAMES: [&str; 12] = [
        "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
    ];
    let octave = (midi as i32 / 12) - 1;
    format!("{}{}", NAMES[(midi % 12) as usize], octave)
}

pub fn is_black_key(midi: u8) -> bool {
    matches!(midi % 12, 1 | 3 | 6 | 8 | 10)
}

pub fn gain_to_db(gain: f32) -> String {
    if gain <= 0.0005 {
        "-inf".into()
    } else {
        let db = 20.0 * gain.log10();
        if db > 0.0 {
            format!("+{db:.1}")
        } else {
            format!("{db:.1}")
        }
    }
}

pub fn compute_peaks(samples: &[f32], buckets: usize) -> Vec<f32> {
    if samples.is_empty() || buckets == 0 {
        return Vec::new();
    }
    let count = buckets.min(samples.len().max(1));
    let block = (samples.len() / count).max(1);
    let mut peaks = Vec::with_capacity(count);
    let mut max_all = 0.0_f32;
    for i in 0..count {
        let start = i * block;
        let end = (start + block).min(samples.len());
        let mut m = 0.0_f32;
        for &s in &samples[start..end] {
            let a = s.abs();
            if a > m {
                m = a;
            }
        }
        if m > max_all {
            max_all = m;
        }
        peaks.push(m);
    }
    if max_all > 0.01 && max_all < 0.85 {
        let scale = 0.9 / max_all;
        for p in &mut peaks {
            *p = (*p * scale).min(1.0);
        }
    }
    peaks
}

struct IdGen(u64);
impl IdGen {
    fn next(&mut self) -> u64 {
        self.0 += 1;
        self.0
    }
}

fn drum_pattern_a(ids: &mut IdGen) -> Vec<MidiNote> {
    let mut notes = Vec::new();
    for (b, v) in [(0.0, 0.95), (1.5, 0.72), (2.0, 0.95), (3.25, 0.72)] {
        notes.push(MidiNote { id: ids.next(), pitch: 36, start_beat: b, duration_beats: 0.25, velocity: v });
    }
    for b in [1.0, 3.0] {
        notes.push(MidiNote { id: ids.next(), pitch: 38, start_beat: b, duration_beats: 0.25, velocity: 0.88 });
    }
    notes.push(MidiNote { id: ids.next(), pitch: 39, start_beat: 3.0, duration_beats: 0.2, velocity: 0.45 });
    for i in 0..8 {
        let v = if i % 2 == 0 { 0.65 } else { 0.38 };
        notes.push(MidiNote { id: ids.next(), pitch: 42, start_beat: i as f32 * 0.5, duration_beats: 0.2, velocity: v });
    }
    notes.push(MidiNote { id: ids.next(), pitch: 46, start_beat: 2.75, duration_beats: 0.25, velocity: 0.55 });
    notes
}

fn bass_notes(ids: &mut IdGen) -> Vec<MidiNote> {
    let raw = [
        (41, 0.0, 0.75, 0.86),
        (41, 1.5, 0.45, 0.70),
        (44, 2.0, 0.50, 0.76),
        (48, 3.0, 0.75, 0.80),
        (37, 4.0, 0.75, 0.86),
        (37, 5.5, 0.45, 0.72),
        (41, 6.0, 0.50, 0.78),
        (44, 7.0, 0.75, 0.75),
    ];
    raw.into_iter()
        .map(|(p, s, d, v)| MidiNote { id: ids.next(), pitch: p, start_beat: s, duration_beats: d, velocity: v })
        .collect()
}

fn ep_chords(ids: &mut IdGen) -> Vec<MidiNote> {
    let chords: [(f32, &[u8]); 4] = [
        (0.0, &[53, 56, 60, 63, 67]),
        (4.0, &[49, 53, 56, 60, 63]),
        (8.0, &[51, 55, 58, 60, 63]),
        (12.0, &[48, 51, 55, 58, 62]),
    ];
    let mut out = Vec::new();
    for (beat, pitches) in chords {
        for (i, &p) in pitches.iter().enumerate() {
            out.push(MidiNote {
                id: ids.next(),
                pitch: p,
                start_beat: beat + i as f32 * 0.03,
                duration_beats: 3.5,
                velocity: if i == 0 { 0.62 } else { 0.5 },
            });
        }
    }
    out
}

fn lead_notes(ids: &mut IdGen) -> Vec<MidiNote> {
    let raw = [
        (72, 0.0, 0.75, 0.68),
        (70, 1.0, 0.50, 0.60),
        (67, 1.5, 1.25, 0.72),
        (68, 3.0, 0.75, 0.58),
        (65, 4.0, 1.50, 0.74),
        (67, 6.0, 0.50, 0.62),
        (70, 6.5, 1.25, 0.66),
    ];
    raw.into_iter()
        .map(|(p, s, d, v)| MidiNote { id: ids.next(), pitch: p, start_beat: s, duration_beats: d, velocity: v })
        .collect()
}

pub fn create_starter_project() -> Project {
    let mut ids = IdGen(1);

    let mut drum_fx = TrackEffects::default();
    drum_fx.compressor.enabled = true;
    drum_fx.eq.low_db = 1.5;
    drum_fx.eq.high_db = 1.5;

    let mut bass_fx = TrackEffects::default();
    bass_fx.eq.low_db = 2.5;
    bass_fx.eq.high_db = -3.0;
    bass_fx.drive = DriveEffect { enabled: true, amount: 0.14 };

    let mut ep_fx = TrackEffects::default();
    ep_fx.reverb = ReverbEffect { enabled: true, decay: 2.1, mix: 0.24 };
    ep_fx.delay = DelayEffect { enabled: true, time_sec: 0.375, feedback: 0.28, mix: 0.14 };

    let mut lead_fx = TrackEffects::default();
    lead_fx.delay = DelayEffect { enabled: true, time_sec: 0.375, feedback: 0.42, mix: 0.28 };
    lead_fx.reverb = ReverbEffect { enabled: true, decay: 2.4, mix: 0.30 };

    let drums_id = ids.next();
    let drum_clips = (0..4)
        .map(|bar| TimelineClip {
            id: ids.next(),
            name: format!("Groove {}", bar + 1),
            clip_type: TrackType::Drum,
            start_beat: (bar * 4) as f32,
            duration_beats: 4.0,
            notes: drum_pattern_a(&mut ids),
            audio_samples: Vec::new(),
            audio_sample_rate: 44100,
            peaks: Vec::new(),
            gain: 1.0,
        })
        .collect();

    let bass_id = ids.next();
    let bass_clips = (0..2)
        .map(|seg| TimelineClip {
            id: ids.next(),
            name: "Fm7 Line".into(),
            clip_type: TrackType::Midi,
            start_beat: (seg * 8) as f32,
            duration_beats: 8.0,
            notes: bass_notes(&mut ids),
            audio_samples: Vec::new(),
            audio_sample_rate: 44100,
            peaks: Vec::new(),
            gain: 1.0,
        })
        .collect();

    let ep_id = ids.next();
    let ep_clip = TimelineClip {
        id: ids.next(),
        name: "Warm Chords".into(),
        clip_type: TrackType::Midi,
        start_beat: 0.0,
        duration_beats: 16.0,
        notes: ep_chords(&mut ids),
        audio_samples: Vec::new(),
        audio_sample_rate: 44100,
        peaks: Vec::new(),
        gain: 1.0,
    };

    let lead_id = ids.next();
    let lead_clip = TimelineClip {
        id: ids.next(),
        name: "Top Motif".into(),
        clip_type: TrackType::Midi,
        start_beat: 8.0,
        duration_beats: 8.0,
        notes: lead_notes(&mut ids),
        audio_samples: Vec::new(),
        audio_sample_rate: 44100,
        peaks: Vec::new(),
        gain: 1.0,
    };

    let audio_id = ids.next();

    Project {
        name: "Late Night Sketch".into(),
        bpm: 102.0,
        beats_per_bar: 4,
        key_root: default_key_root_f(),
        scale_id: ScaleId::Minor,
        key_changes: Vec::new(),
        total_bars: 16,
        loop_enabled: true,
        loop_start_beat: 0.0,
        loop_end_beat: 16.0,
        master: MasterEffects::default(),
        sends: SendBuses::default(),
        tracks: vec![
            Track {
                id: drums_id,
                name: "Drums".into(),
                track_type: TrackType::Drum,
                color: [224, 159, 62],
                volume: 0.86,
                pan: 0.0,
                muted: false,
                solo: false,
                armed: false,
                instrument: InstrumentParams::default_for(InstrumentKind::DrumKit),
                effects: drum_fx,
                sends: TrackSends {
                    reverb: TrackSend { enabled: false, amount: 0.14 },
                    delay: TrackSend { enabled: false, amount: 0.0 },
                },
                automation: Vec::new(),
                clips: drum_clips,
            },
            Track {
                id: bass_id,
                name: "Bass Synth".into(),
                track_type: TrackType::Midi,
                color: [52, 179, 126],
                volume: 0.78,
                pan: 0.0,
                muted: false,
                solo: false,
                armed: false,
                instrument: InstrumentParams::default_for(InstrumentKind::BassSynth),
                effects: bass_fx,
                sends: TrackSends::default(),
                automation: Vec::new(),
                clips: bass_clips,
            },
            Track {
                id: ep_id,
                name: "Electric Piano".into(),
                track_type: TrackType::Midi,
                color: [50, 168, 194],
                volume: 0.72,
                pan: -0.14,
                muted: false,
                solo: false,
                armed: false,
                instrument: InstrumentParams::default_for(InstrumentKind::ElectricPiano),
                effects: ep_fx,
                sends: TrackSends {
                    reverb: TrackSend { enabled: true, amount: 0.34 },
                    delay: TrackSend { enabled: false, amount: 0.18 },
                },
                automation: Vec::new(),
                clips: vec![ep_clip],
            },
            Track {
                id: lead_id,
                name: "Poly Lead".into(),
                track_type: TrackType::Midi,
                color: [139, 123, 232],
                volume: 0.58,
                pan: 0.16,
                muted: false,
                solo: false,
                armed: false,
                instrument: InstrumentParams::default_for(InstrumentKind::PolySynth),
                effects: lead_fx,
                sends: TrackSends {
                    reverb: TrackSend { enabled: true, amount: 0.28 },
                    delay: TrackSend { enabled: true, amount: 0.42 },
                },
                automation: Vec::new(),
                clips: vec![lead_clip],
            },
            Track {
                id: audio_id,
                name: "Audio / Vocals".into(),
                track_type: TrackType::Audio,
                color: [224, 106, 90],
                volume: 0.85,
                pan: 0.0,
                muted: false,
                solo: false,
                armed: false,
                instrument: InstrumentParams::default_for(InstrumentKind::PolySynth),
                effects: TrackEffects::default(),
                sends: TrackSends::default(),
                automation: Vec::new(),
                clips: Vec::new(),
            },
        ],
    }
}

pub fn create_blank_project() -> Project {
    Project {
        name: "Untitled Session".into(),
        bpm: 120.0,
        beats_per_bar: 4,
        key_root: 0,
        scale_id: ScaleId::Major,
        key_changes: Vec::new(),
        total_bars: 16,
        loop_enabled: false,
        loop_start_beat: 0.0,
        loop_end_beat: 16.0,
        master: MasterEffects::default(),
        sends: SendBuses::default(),
        tracks: vec![
            Track {
                id: 1,
                name: "Drums".into(),
                track_type: TrackType::Drum,
                color: [224, 159, 62],
                volume: 0.85,
                pan: 0.0,
                muted: false,
                solo: false,
                armed: false,
                instrument: InstrumentParams::default_for(InstrumentKind::DrumKit),
                effects: TrackEffects::default(),
                sends: TrackSends::default(),
                automation: Vec::new(),
                clips: vec![TimelineClip {
                    id: 100,
                    name: "Pattern 1".into(),
                    clip_type: TrackType::Drum,
                    start_beat: 0.0,
                    duration_beats: 4.0,
                    notes: Vec::new(),
                    audio_samples: Vec::new(),
                    audio_sample_rate: 44100,
                    peaks: Vec::new(),
                    gain: 1.0,
                }],
            },
            Track {
                id: 2,
                name: "Audio 1".into(),
                track_type: TrackType::Audio,
                color: [224, 106, 90],
                volume: 0.85,
                pan: 0.0,
                muted: false,
                solo: false,
                armed: false,
                instrument: InstrumentParams::default_for(InstrumentKind::PolySynth),
                effects: TrackEffects::default(),
                sends: TrackSends::default(),
                automation: Vec::new(),
                clips: Vec::new(),
            },
        ],
    }
}
