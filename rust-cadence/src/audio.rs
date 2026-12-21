use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, Stream, StreamConfig};

use crate::dsp::{MasterFxChain, SimpleReverb, TrackFxChain, Voice};
use crate::model::{InstrumentParams, Project, TrackType};

#[derive(Default)]
pub struct MeterState {
    pub master_peak: f32,
    pub master_peak_l: f32,
    pub master_peak_r: f32,
    pub send_reverb_peak: f32,
    pub send_delay_peak: f32,
    pub track_peaks: HashMap<u64, f32>,
    pub input_level: f32,
    pub playhead_beat: f32,
    pub is_playing: bool,
    pub is_recording: bool,
}

struct PendingNoteRelease {
    track_id: u64,
    pitch: u8,
    end_beat: f32,
}

pub struct SharedAudio {
    pub project: Project,
    pub is_playing: bool,
    pub is_recording: bool,
    pub metronome: bool,
    pub playhead_beat: f32,
    pub sample_rate: f32,
    pub master_peak: f32,
    pub master_peak_l: f32,
    pub master_peak_r: f32,
    pub send_reverb_peak: f32,
    pub send_delay_peak: f32,
    pub input_level: f32,
    pub track_peaks: HashMap<u64, f32>,
    pub recorded_samples: Vec<f32>,
    pub record_start_beat: f32,
    voices: Vec<Voice>,
    pending_releases: Vec<PendingNoteRelease>,
    last_beat_scheduled: f32,
    last_metro_beat: i32,
    metro_env: f32,
    metro_phase: f32,
    metro_high: bool,
    seed: u32,
}

impl SharedAudio {
    fn new(project: Project, sample_rate: f32) -> Self {
        Self {
            project,
            is_playing: false,
            is_recording: false,
            metronome: false,
            playhead_beat: 0.0,
            sample_rate,
            master_peak: 0.0,
            master_peak_l: 0.0,
            master_peak_r: 0.0,
            send_reverb_peak: 0.0,
            send_delay_peak: 0.0,
            input_level: 0.0,
            track_peaks: HashMap::new(),
            recorded_samples: Vec::new(),
            record_start_beat: 0.0,
            voices: Vec::new(),
            pending_releases: Vec::new(),
            last_beat_scheduled: -0.001,
            last_metro_beat: -1,
            metro_env: 0.0,
            metro_phase: 0.0,
            metro_high: false,
            seed: 42,
        }
    }

    fn trigger_live_note(&mut self, track_id: u64, params: InstrumentParams, pitch: u8, velocity: f32) {
        self.seed = self.seed.wrapping_add(37);
        self.voices.push(Voice::trigger(track_id, params, pitch, velocity, self.seed));
    }

    fn release_live_note(&mut self, track_id: u64, pitch: u8) {
        for v in &mut self.voices {
            if v.track_id == track_id && v.pitch == pitch && v.release_start.is_none() {
                v.release();
            }
        }
    }
}

pub struct AudioEngine {
    pub shared: Arc<Mutex<SharedAudio>>,
    _output_stream: Option<Stream>,
    _input_stream: Option<Stream>,
    pub sample_rate: u32,
    pub status_message: Option<String>,
}

impl AudioEngine {
    pub fn start(initial_project: Project) -> Self {
        let host = cpal::default_host();
        let out_device = host.default_output_device();

        let (sample_rate, output_stream, status_message) = match out_device {
            None => (44100, None, Some("No audio output device found.".into())),
            Some(device) => match device.default_output_config() {
                Err(e) => (44100, None, Some(format!("Audio config error: {e}"))),
                Ok(supported) => {
                    let sr = supported.sample_rate().0;
                    let channels = supported.channels() as usize;
                    let format = supported.sample_format();
                    let config: StreamConfig = supported.into();
                    let shared = Arc::new(Mutex::new(SharedAudio::new(initial_project.clone(), sr as f32)));
                    let stream = build_output_stream(&device, &config, format, channels, Arc::clone(&shared));
                    match stream {
                        Ok(s) => {
                            let _ = s.play();
                            return Self {
                                shared,
                                _output_stream: Some(s),
                                _input_stream: None,
                                sample_rate: sr,
                                status_message: None,
                            };
                        }
                        Err(e) => (sr, None, Some(format!("Audio stream error: {e}"))),
                    }
                }
            },
        };

        let shared = Arc::new(Mutex::new(SharedAudio::new(initial_project, sample_rate as f32)));
        Self {
            shared,
            _output_stream: output_stream,
            _input_stream: None,
            sample_rate,
            status_message,
        }
    }

    pub fn sync_project(&self, project: &Project, metronome: bool) {
        if let Ok(mut s) = self.shared.lock() {
            s.project = project.clone();
            s.metronome = metronome;
        }
    }

    pub fn play(&self) {
        if let Ok(mut s) = self.shared.lock() {
            s.is_playing = true;
            s.last_beat_scheduled = s.playhead_beat - 0.0001;
            s.last_metro_beat = s.playhead_beat.floor() as i32 - 1;
        }
    }

    pub fn pause(&self) {
        if let Ok(mut s) = self.shared.lock() {
            s.is_playing = false;
            for v in &mut s.voices {
                v.release();
            }
            s.pending_releases.clear();
        }
    }

    pub fn stop(&self) {
        if let Ok(mut s) = self.shared.lock() {
            s.is_playing = false;
            s.playhead_beat = 0.0;
            s.last_beat_scheduled = -0.0001;
            s.last_metro_beat = -1;
            for v in &mut s.voices {
                v.release();
            }
            s.pending_releases.clear();
        }
    }

    pub fn seek(&self, beat: f32) {
        if let Ok(mut s) = self.shared.lock() {
            s.playhead_beat = beat.max(0.0);
            s.last_beat_scheduled = s.playhead_beat - 0.0001;
            s.last_metro_beat = s.playhead_beat.floor() as i32 - 1;
            s.pending_releases.clear();
        }
    }

    pub fn note_on(&self, track_id: u64, params: InstrumentParams, pitch: u8, velocity: f32) {
        if let Ok(mut s) = self.shared.lock() {
            s.trigger_live_note(track_id, params, pitch, velocity);
        }
    }

    pub fn note_off(&self, track_id: u64, pitch: u8) {
        if let Ok(mut s) = self.shared.lock() {
            s.release_live_note(track_id, pitch);
        }
    }

    pub fn start_recording(&mut self) -> Result<(), String> {
        let host = cpal::default_host();
        let device = host
            .default_input_device()
            .ok_or_else(|| "No microphone input device found.".to_string())?;
        let supported = device.default_input_config().map_err(|e| e.to_string())?;
        let channels = supported.channels() as usize;
        let format = supported.sample_format();
        let config: StreamConfig = supported.into();

        if let Ok(mut s) = self.shared.lock() {
            s.recorded_samples.clear();
            s.record_start_beat = s.playhead_beat;
            s.is_recording = true;
            s.is_playing = true;
            s.last_beat_scheduled = s.playhead_beat - 0.0001;
        }

        let shared_in = Arc::clone(&self.shared);
        let stream = match format {
            SampleFormat::F32 => device.build_input_stream(
                &config,
                move |data: &[f32], _| push_input_samples(&shared_in, data, channels),
                |_| {},
                None,
            ),
            SampleFormat::I16 => device.build_input_stream(
                &config,
                move |data: &[i16], _| {
                    let f: Vec<f32> = data.iter().map(|&v| v as f32 / i16::MAX as f32).collect();
                    push_input_samples(&shared_in, &f, channels);
                },
                |_| {},
                None,
            ),
            _ => return Err("Unsupported input sample format.".into()),
        }
        .map_err(|e| e.to_string())?;

        stream.play().map_err(|e| e.to_string())?;
        self._input_stream = Some(stream);
        Ok(())
    }

    pub fn stop_recording(&mut self) -> (Vec<f32>, f32, u32) {
        self._input_stream = None;
        if let Ok(mut s) = self.shared.lock() {
            s.is_recording = false;
            s.input_level = 0.0;
            let samples = std::mem::take(&mut s.recorded_samples);
            let start = s.record_start_beat;
            let sr = s.sample_rate as u32;
            (samples, start, sr)
        } else {
            (Vec::new(), 0.0, self.sample_rate)
        }
    }

    pub fn meter_snapshot(&self) -> MeterState {
        if let Ok(s) = self.shared.lock() {
            MeterState {
                master_peak: s.master_peak,
                master_peak_l: s.master_peak_l,
                master_peak_r: s.master_peak_r,
                send_reverb_peak: s.send_reverb_peak,
                send_delay_peak: s.send_delay_peak,
                track_peaks: s.track_peaks.clone(),
                input_level: s.input_level,
                playhead_beat: s.playhead_beat,
                is_playing: s.is_playing,
                is_recording: s.is_recording,
            }
        } else {
            MeterState::default()
        }
    }
}

fn push_input_samples(shared: &Arc<Mutex<SharedAudio>>, data: &[f32], channels: usize) {
    if let Ok(mut s) = shared.lock() {
        let mut peak = 0.0_f32;
        for frame in data.chunks(channels.max(1)) {
            let mono: f32 = frame.iter().copied().sum::<f32>() / frame.len() as f32;
            if mono.abs() > peak {
                peak = mono.abs();
            }
            if s.is_recording {
                s.recorded_samples.push(mono);
            }
        }
        s.input_level = s.input_level * 0.7 + peak * 0.3;
    }
}

fn build_output_stream(
    device: &cpal::Device,
    config: &StreamConfig,
    format: SampleFormat,
    channels: usize,
    shared: Arc<Mutex<SharedAudio>>,
) -> Result<Stream, cpal::BuildStreamError> {
    let sr = config.sample_rate.0 as f32;
    let mut fx_map: HashMap<u64, TrackFxChain> = HashMap::new();
    let mut master_fx = MasterFxChain::new(sr);
    let mut send_reverb = SimpleReverb::new(sr);
    let mut send_delay_buf = vec![0.0_f32; (sr * 1.5) as usize];
    let mut send_delay_pos = 0_usize;
    let mut send_delay_lp = 0.0_f32;

    let mut render_frame = move || -> (f32, f32) {
        let Ok(mut s) = shared.try_lock() else {
            return (0.0, 0.0);
        };

        let bpm = s.project.bpm.max(20.0);
        let beats_per_frame = bpm / (60.0 * sr);
        let any_solo = s.project.tracks.iter().any(|t| t.solo);
        let bpb = s.project.beats_per_bar as f32;
        let furthest_clip_end = s
            .project
            .tracks
            .iter()
            .flat_map(|t| t.clips.iter())
            .map(|c| c.start_beat + c.duration_beats)
            .fold(0.0_f32, f32::max);
        let adaptive_end = ((s.project.total_bars as f32 * bpb).max((furthest_clip_end / bpb).ceil() * bpb)).max(bpb * 4.0);

        if s.is_playing {
            let prev = s.last_beat_scheduled;
            let cur = s.playhead_beat;

            // Metronome click
            if s.metronome {
                let b_int = cur.floor() as i32;
                if b_int > s.last_metro_beat {
                    s.last_metro_beat = b_int;
                    s.metro_env = 1.0;
                    s.metro_high = b_int % (s.project.beats_per_bar as i32) == 0;
                }
            }

            // Collect notes to trigger cleanly before borrowing voices
            let mut to_trigger: Vec<(u64, InstrumentParams, u8, f32, f32)> = Vec::new();
            for tr in &s.project.tracks {
                if tr.muted || (any_solo && !tr.solo) || tr.track_type == TrackType::Audio {
                    continue;
                }
                for clip in &tr.clips {
                    let clip_end = clip.start_beat + clip.duration_beats;
                    for n in &clip.notes {
                        let abs_start = clip.start_beat + n.start_beat;
                        if abs_start < clip_end && abs_start > prev && abs_start <= cur {
                            let end_beat = (abs_start + n.duration_beats).min(clip_end);
                            to_trigger.push((tr.id, tr.instrument.clone(), n.pitch, n.velocity, end_beat));
                        }
                    }
                }
            }
            for (tid, params, pitch, vel, end_beat) in to_trigger {
                s.trigger_live_note(tid, params, pitch, vel);
                s.pending_releases.push(PendingNoteRelease {
                    track_id: tid,
                    pitch,
                    end_beat,
                });
            }

            // Release finished MIDI notes
            let cur_b = s.playhead_beat;
            let mut still_pending = Vec::with_capacity(s.pending_releases.len());
            let releases: Vec<PendingNoteRelease> = std::mem::take(&mut s.pending_releases);
            for pr in releases {
                if cur_b >= pr.end_beat {
                    s.release_live_note(pr.track_id, pr.pitch);
                } else {
                    still_pending.push(pr);
                }
            }
            s.pending_releases = still_pending;

            s.last_beat_scheduled = cur;
            let mut next = cur + beats_per_frame;
            if !s.is_recording && s.project.loop_enabled && s.project.loop_end_beat > s.project.loop_start_beat + 0.25 {
                if next >= s.project.loop_end_beat {
                    next = s.project.loop_start_beat;
                    s.last_beat_scheduled = next - 0.0001;
                    s.last_metro_beat = next.floor() as i32 - 1;
                    s.pending_releases.clear();
                }
            } else if !s.is_recording && next >= adaptive_end {
                s.is_playing = false;
                next = 0.0;
                s.last_beat_scheduled = -0.0001;
            }
            s.playhead_beat = next;
        }

        // Render active synth/drum voices grouped per track
        let mut track_samples: HashMap<u64, f32> = HashMap::new();
        for v in &mut s.voices {
            let val = v.next_sample(sr);
            *track_samples.entry(v.track_id).or_insert(0.0) += val;
        }
        s.voices.retain(|v| v.active);

        let cur_beat = s.playhead_beat;
        let is_playing = s.is_playing;
        let mut mix_l = 0.0_f32;
        let mut mix_r = 0.0_f32;
        let mut rev_send_sum = 0.0_f32;
        let mut dly_send_sum = 0.0_f32;
        let mut peak_updates: Vec<(u64, f32)> = Vec::with_capacity(s.project.tracks.len());

        for tr in &s.project.tracks {
            let fx_chain = fx_map.entry(tr.id).or_insert_with(|| TrackFxChain::new(sr));
            fx_chain.update_eq(&tr.effects);

            let audible = !tr.muted && (!any_solo || tr.solo);
            let mut sample = *track_samples.get(&tr.id).unwrap_or(&0.0);

            if is_playing && tr.track_type == TrackType::Audio {
                for clip in &tr.clips {
                    let clip_end = clip.start_beat + clip.duration_beats;
                    if cur_beat >= clip.start_beat && cur_beat < clip_end && !clip.audio_samples.is_empty() {
                        let local_sec = (cur_beat - clip.start_beat) * 60.0 / bpm;
                        let src_sr = if clip.audio_sample_rate > 0 { clip.audio_sample_rate as f32 } else { sr };
                        let idx = (local_sec * src_sr) as usize;
                        if idx < clip.audio_samples.len() {
                            sample += clip.audio_samples[idx] * clip.gain;
                        }
                    }
                }
            }

            let processed = fx_chain.process_sample(sample, &tr.effects) * if audible { tr.volume } else { 0.0 };
            peak_updates.push((tr.id, processed.abs()));
            if tr.sends.reverb.enabled {
                rev_send_sum += processed * tr.sends.reverb.amount.clamp(0.0, 1.0);
            }
            if tr.sends.delay.enabled {
                dly_send_sum += processed * tr.sends.delay.amount.clamp(0.0, 1.0);
            }
            let pan = (tr.pan + 1.0) * 0.5;
            mix_l += processed * (1.0 - pan).sqrt();
            mix_r += processed * pan.sqrt();
        }

        // Process shared Reverb Send / Return Bus -> feed into Master Bus
        let rev_cfg = &s.project.sends.reverb;
        let rev_wet = send_reverb.process(rev_send_sum, rev_cfg.decay.clamp(0.6, 4.0), 1.0) - rev_send_sum * 0.65;
        let rev_ret = if rev_cfg.enabled { rev_wet * rev_cfg.level.clamp(0.0, 1.25) } else { 0.0 };
        mix_l += rev_ret * 0.72;
        mix_r += rev_ret * 0.72;

        // Process shared Delay Send / Return Bus -> feed into Master Bus
        let dly_cfg = &s.project.sends.delay;
        let d_samples = ((dly_cfg.time_sec.clamp(0.05, 1.0) * sr) as usize)
            .max(1)
            .min(send_delay_buf.len() - 1);
        let read_idx = (send_delay_pos + send_delay_buf.len() - d_samples) % send_delay_buf.len();
        let delayed = send_delay_buf[read_idx];
        send_delay_lp = delayed * 0.6 + send_delay_lp * 0.4;
        let dly_fb = if dly_cfg.enabled { dly_cfg.feedback.clamp(0.0, 0.84) } else { 0.0 };
        send_delay_buf[send_delay_pos] = dly_send_sum + send_delay_lp * dly_fb;
        send_delay_pos = (send_delay_pos + 1) % send_delay_buf.len();
        let dly_ret = if dly_cfg.enabled { delayed * dly_cfg.level.clamp(0.0, 1.25) } else { 0.0 };
        mix_l += dly_ret * 0.72;
        mix_r += dly_ret * 0.72;

        // Metronome click mix
        if s.metro_env > 0.002 {
            let freq = if s.metro_high { 1180.0 } else { 840.0 };
            let click = (s.metro_phase * 2.0 * std::f32::consts::PI).sin() * s.metro_env * 0.16;
            s.metro_phase += freq / sr;
            s.metro_env *= 0.996;
            mix_l += click;
            mix_r += click;
        }

        master_fx.update_eq(&s.project.master);
        let (out_l, out_r) = master_fx.process_stereo(mix_l, mix_r, &s.project.master);

        for (tid, p) in peak_updates {
            let entry = s.track_peaks.entry(tid).or_insert(0.0);
            *entry = (*entry * 0.9992).max(p);
        }
        s.send_reverb_peak = (s.send_reverb_peak * 0.9992).max(rev_ret.abs());
        s.send_delay_peak = (s.send_delay_peak * 0.9992).max(dly_ret.abs());
        s.master_peak_l = (s.master_peak_l * 0.9992).max(out_l.abs());
        s.master_peak_r = (s.master_peak_r * 0.9992).max(out_r.abs());
        s.master_peak = s.master_peak_l.max(s.master_peak_r);

        (out_l, out_r)
    };

    match format {
        SampleFormat::F32 => device.build_output_stream(
            config,
            move |out: &mut [f32], _| {
                for frame in out.chunks_mut(channels) {
                    let (l, r) = render_frame();
                    if channels >= 2 {
                        frame[0] = l;
                        frame[1] = r;
                        for ch in frame.iter_mut().skip(2) {
                            *ch = 0.0;
                        }
                    } else if let Some(ch) = frame.first_mut() {
                        *ch = (l + r) * 0.5;
                    }
                }
            },
            |_| {},
            None,
        ),
        SampleFormat::I16 => device.build_output_stream(
            config,
            move |out: &mut [i16], _| {
                for frame in out.chunks_mut(channels) {
                    let (l, r) = render_frame();
                    if channels >= 2 {
                        frame[0] = (l * 32767.0) as i16;
                        frame[1] = (r * 32767.0) as i16;
                        for ch in frame.iter_mut().skip(2) {
                            *ch = 0;
                        }
                    } else if let Some(ch) = frame.first_mut() {
                        *ch = (((l + r) * 0.5) * 32767.0) as i16;
                    }
                }
            },
            |_| {},
            None,
        ),
        _ => device.build_output_stream(
            config,
            move |out: &mut [u16], _| {
                for frame in out.chunks_mut(channels) {
                    let (l, r) = render_frame();
                    let lv = ((l * 0.5 + 0.5).clamp(0.0, 1.0) * 65535.0) as u16;
                    let rv = ((r * 0.5 + 0.5).clamp(0.0, 1.0) * 65535.0) as u16;
                    if channels >= 2 {
                        frame[0] = lv;
                        frame[1] = rv;
                    } else if let Some(ch) = frame.first_mut() {
                        *ch = lv;
                    }
                }
            },
            |_| {},
            None,
        ),
    }
}
