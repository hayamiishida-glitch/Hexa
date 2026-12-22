use std::collections::{HashMap, HashSet};
use std::path::Path;

use egui::{
    Align, Color32, Key, Layout, Pos2, Rect, RichText, Rounding, ScrollArea, Sense, Stroke, Vec2,
};

use crate::audio::AudioEngine;
use crate::dsp::{export_project_to_wav, load_wav_file, parse_midi_file};
use crate::model::{
    compute_peaks, create_blank_project, create_starter_project, gain_to_db, is_black_key,
    midi_to_name, AccentId, DensityId, DockTab, InstrumentKind, InstrumentParams, MidiNote,
    Preferences, Project, ScaleId, ThemeId, TimelineClip, Track, TrackEffects, TrackType, Waveform,
    DRUM_LANES, TRACK_COLORS,
};
use crate::theme::{apply_theme, Palette};

struct ClipDragState {
    source_track_id: u64,
    clip_id: u64,
    clip_name: String,
    clip_type: TrackType,
    duration_beats: f32,
    grab_offset_beats: f32,
    target_track_id: u64,
    preview_beat: f32,
    valid: bool,
}

pub struct HexaApp {
    project: Project,
    prefs: Preferences,
    audio: AudioEngine,
    selected_track_id: Option<u64>,
    selected_clip_id: Option<u64>,
    expanded_tracks: HashSet<u64>,
    clip_drag: Option<ClipDragState>,
    dock_tab: DockTab,
    fx_master: bool,
    octave: i32,
    held_keys: HashSet<Key>,
    record_track_id: Option<u64>,
    midi_record_clip: Option<(u64, u64, f32)>,
    recording_note_starts: HashMap<u8, (f32, u64)>,
    next_id: u64,
    show_customize: bool,
    show_export: bool,
    show_project: bool,
    export_loop_only: bool,
    export_path: String,
    project_path: String,
    wav_import_path: String,
    status_toast: Option<(String, f64)>,
}

impl HexaApp {
    pub fn new(_cc: &eframe::CreationContext<'_>) -> Self {
        let project = create_starter_project();
        let selected_track_id = project.tracks.first().map(|t| t.id);
        let selected_clip_id = project.tracks.first().and_then(|t| t.clips.first().map(|c| c.id));
        let audio = AudioEngine::start(project.clone());
        let status_toast = audio.status_message.clone().map(|m| (m, 0.0));

        Self {
            project,
            prefs: Preferences::default(),
            audio,
            selected_track_id,
            selected_clip_id,
            expanded_tracks: HashSet::new(),
            clip_drag: None,
            dock_tab: DockTab::Editor,
            fx_master: false,
            octave: 4,
            held_keys: HashSet::new(),
            record_track_id: None,
            midi_record_clip: None,
            recording_note_starts: HashMap::new(),
            next_id: 5000,
            show_customize: false,
            show_export: false,
            show_project: false,
            export_loop_only: true,
            export_path: "hexa-mixdown.wav".into(),
            project_path: "project.hexa.json".into(),
            wav_import_path: "sample.wav".into(),
            status_toast,
        }
    }

    fn uid(&mut self) -> u64 {
        self.next_id += 1;
        self.next_id
    }

    fn toast(&mut self, ctx: &egui::Context, msg: impl Into<String>) {
        let now = ctx.input(|i| i.time);
        self.status_toast = Some((msg.into(), now + 3.2));
    }

    fn rgb(c: [u8; 3]) -> Color32 {
        Color32::from_rgb(c[0], c[1], c[2])
    }

    fn snap(&self, beat: f32) -> f32 {
        if self.prefs.snap_beats <= 0.0 {
            beat.max(0.0)
        } else {
            ((beat / self.prefs.snap_beats).round() * self.prefs.snap_beats).max(0.0)
        }
    }

    fn handle_shortcuts(&mut self, ctx: &egui::Context) {
        if ctx.wants_keyboard_input() {
            return;
        }
        let (space, enter, rec, metro, del) = ctx.input(|i| {
            (
                i.key_pressed(Key::Space),
                i.key_pressed(Key::Enter),
                i.key_pressed(Key::R),
                i.key_pressed(Key::M),
                i.key_pressed(Key::Delete) || i.key_pressed(Key::Backspace),
            )
        });

        if space {
            let m = self.audio.meter_snapshot();
            if m.is_playing {
                if m.is_recording || self.midi_record_clip.is_some() {
                    self.finish_audio_recording(ctx);
                }
                self.audio.pause();
            } else {
                self.audio.play();
            }
        }
        if enter {
            if self.audio.meter_snapshot().is_recording || self.midi_record_clip.is_some() {
                self.finish_audio_recording(ctx);
            }
            self.audio.stop();
        }
        if rec {
            self.toggle_record(ctx);
        }
        if metro {
            self.prefs.metronome_enabled = !self.prefs.metronome_enabled;
        }
        if del {
            self.delete_selected_clip();
        }

        // Playable QWERTY keyboard (A-;)
        let bindings: [(Key, i32); 13] = [
            (Key::A, 0),
            (Key::W, 1),
            (Key::S, 2),
            (Key::E, 3),
            (Key::D, 4),
            (Key::F, 5),
            (Key::T, 6),
            (Key::G, 7),
            (Key::Y, 8),
            (Key::H, 9),
            (Key::U, 10),
            (Key::J, 11),
            (Key::K, 12),
        ];

        if let Some(tr) = self.selected_track_clone() {
            if tr.track_type != TrackType::Audio {
                let base_midi = (self.octave + 1) * 12;
                let now_beat = self.audio.meter_snapshot().playhead_beat;
                for (key, offset) in bindings {
                    let down = ctx.input(|i| i.key_down(key));
                    let pitch = (base_midi + offset).clamp(24, 108) as u8;
                    if down && !self.held_keys.contains(&key) {
                        self.held_keys.insert(key);
                        self.audio.note_on(tr.id, tr.instrument.clone(), pitch, 0.82);
                        if let Some((rec_tid, _, _)) = self.midi_record_clip {
                            if rec_tid == tr.id {
                                self.recording_note_starts.insert(pitch, (now_beat, tr.id));
                            }
                        }
                    } else if !down && self.held_keys.contains(&key) {
                        self.held_keys.remove(&key);
                        if let Some((start_beat, note_tid)) = self.recording_note_starts.remove(&pitch) {
                            self.audio.note_off(note_tid, pitch);
                            self.push_recorded_midi_note(note_tid, pitch, start_beat, now_beat);
                        } else {
                            self.audio.note_off(tr.id, pitch);
                        }
                    }
                }
            }
        }
    }

    fn push_recorded_midi_note(&mut self, track_id: u64, pitch: u8, start_beat: f32, end_beat: f32) {
        let Some((rec_tid, rec_cid, clip_start)) = self.midi_record_clip else {
            return;
        };
        if rec_tid != track_id {
            return;
        }
        let rel_start = (start_beat - clip_start).max(0.0);
        let dur = (end_beat - start_beat).max(0.18);
        let bpb = self.project.beats_per_bar.max(1) as f32;
        let nid = self.uid();
        if let Some(tr) = self.project.tracks.iter_mut().find(|t| t.id == rec_tid) {
            if let Some(clip) = tr.clips.iter_mut().find(|c| c.id == rec_cid) {
                clip.notes.push(MidiNote {
                    id: nid,
                    pitch,
                    start_beat: rel_start,
                    duration_beats: dur,
                    velocity: 0.82,
                });
                clip.duration_beats = clip
                    .duration_beats
                    .max(((rel_start + dur) / bpb).ceil() * bpb);
            }
        }
    }

    fn selected_track_clone(&self) -> Option<Track> {
        let tid = self.selected_track_id?;
        self.project.tracks.iter().find(|t| t.id == tid).cloned()
    }

    fn toggle_record(&mut self, ctx: &egui::Context) {
        if self.audio.meter_snapshot().is_recording || self.midi_record_clip.is_some() {
            self.finish_audio_recording(ctx);
            self.audio.pause();
            return;
        }
        // Smart target selection: selected+armed -> first armed -> selected -> first audio -> first
        let selected_armed = self
            .selected_track_id
            .and_then(|sid| self.project.tracks.iter().find(|t| t.id == sid && t.armed))
            .map(|t| (t.id, t.track_type));
        let target = selected_armed
            .or_else(|| self.project.tracks.iter().find(|t| t.armed).map(|t| (t.id, t.track_type)))
            .or_else(|| {
                self.selected_track_id
                    .and_then(|sid| self.project.tracks.iter().find(|t| t.id == sid))
                    .map(|t| (t.id, t.track_type))
            })
            .or_else(|| {
                self.project
                    .tracks
                    .iter()
                    .find(|t| t.track_type == TrackType::Audio)
                    .map(|t| (t.id, t.track_type))
            })
            .or_else(|| self.project.tracks.first().map(|t| (t.id, t.track_type)));

        let Some((tid, tt)) = target else {
            self.toast(ctx, "Add a track before recording.");
            return;
        };

        if tt == TrackType::Audio {
            if let Some(tr) = self.project.tracks.iter_mut().find(|t| t.id == tid) {
                tr.armed = true;
            }
            self.selected_track_id = Some(tid);
            self.record_track_id = Some(tid);
            match self.audio.start_recording() {
                Ok(()) => self.toast(ctx, "Recording audio input... Press Space or R to stop."),
                Err(e) => {
                    self.record_track_id = None;
                    self.toast(ctx, format!("Recording error: {e}"));
                }
            }
        } else {
            let now_beat = self.audio.meter_snapshot().playhead_beat.floor().max(0.0);
            let bpb = self.project.beats_per_bar.max(1) as f32;
            let cid = self.uid();
            if let Some(tr) = self.project.tracks.iter_mut().find(|t| t.id == tid) {
                tr.armed = true;
                let take_num = tr.clips.iter().filter(|c| c.name.starts_with("Live Take")).count() + 1;
                tr.clips.push(TimelineClip {
                    id: cid,
                    name: format!("Live Take {take_num}"),
                    clip_type: tt,
                    start_beat: now_beat,
                    duration_beats: bpb,
                    notes: Vec::new(),
                    audio_samples: Vec::new(),
                    audio_sample_rate: 44100,
                    peaks: Vec::new(),
                    gain: 1.0,
                });
            }
            self.selected_track_id = Some(tid);
            self.selected_clip_id = Some(cid);
            self.midi_record_clip = Some((tid, cid, now_beat));
            self.recording_note_starts.clear();
            self.audio.play();
            self.toast(ctx, "Live take recording — play keys A–K, press Space or R to stop.");
        }
    }

    fn finish_audio_recording(&mut self, ctx: &egui::Context) {
        // Flush any active MIDI live take and prune empty ghost clips
        if let Some((rec_tid, rec_cid, clip_start)) = self.midi_record_clip.take() {
            let end_beat = self.audio.meter_snapshot().playhead_beat;
            let held: Vec<(u8, f32, u64)> = self
                .recording_note_starts
                .drain()
                .map(|(p, (sb, tid))| (p, sb, tid))
                .collect();
            for (pitch, start_beat, note_tid) in held {
                self.audio.note_off(note_tid, pitch);
                if note_tid == rec_tid {
                    let rel_start = (start_beat - clip_start).max(0.0);
                    let dur = (end_beat - start_beat).max(0.18);
                    let nid = self.uid();
                    if let Some(tr) = self.project.tracks.iter_mut().find(|t| t.id == rec_tid) {
                        if let Some(clip) = tr.clips.iter_mut().find(|c| c.id == rec_cid) {
                            clip.notes.push(MidiNote {
                                id: nid,
                                pitch,
                                start_beat: rel_start,
                                duration_beats: dur,
                                velocity: 0.82,
                            });
                        }
                    }
                }
            }
            let bpb = self.project.beats_per_bar.max(1) as f32;
            if let Some(tr) = self.project.tracks.iter_mut().find(|t| t.id == rec_tid) {
                let empty = tr
                    .clips
                    .iter()
                    .find(|c| c.id == rec_cid)
                    .map(|c| c.notes.is_empty())
                    .unwrap_or(false);
                if empty {
                    tr.clips.retain(|c| c.id != rec_cid);
                    self.selected_clip_id = None;
                } else if let Some(clip) = tr.clips.iter_mut().find(|c| c.id == rec_cid) {
                    let last_end = clip
                        .notes
                        .iter()
                        .map(|n| n.start_beat + n.duration_beats)
                        .fold(0.0_f32, f32::max);
                    clip.duration_beats = bpb.max((last_end / 2.0).ceil() * 2.0);
                    let count = clip.notes.len();
                    self.selected_clip_id = Some(rec_cid);
                    self.toast(ctx, format!("Saved live take ({count} notes)."));
                }
            }
        }

        let target_tid = self.record_track_id.take();
        let (samples, start_beat, sr) = self.audio.stop_recording();
        if samples.len() < 512 {
            return;
        }
        let dur_sec = samples.len() as f32 / sr.max(1) as f32;
        let dur_beats = (dur_sec * self.project.bpm / 60.0).max(0.5);
        let peaks = compute_peaks(&samples, 220);
        let cid = self.uid();
        let track_idx = target_tid
            .and_then(|id| self.project.tracks.iter().position(|t| t.id == id))
            .or_else(|| {
                self.project
                    .tracks
                    .iter()
                    .position(|t| t.track_type == TrackType::Audio && t.armed)
            });
        if let Some(idx) = track_idx {
            let tid = self.project.tracks[idx].id;
            let tr = &mut self.project.tracks[idx];
            let take_num = tr.clips.len() + 1;
            tr.clips.push(TimelineClip {
                id: cid,
                name: format!("Take {take_num}"),
                clip_type: TrackType::Audio,
                start_beat,
                duration_beats: dur_beats,
                notes: Vec::new(),
                audio_samples: samples,
                audio_sample_rate: sr,
                peaks,
                gain: 1.0,
            });
            self.selected_track_id = Some(tid);
            self.selected_clip_id = Some(cid);
            self.toast(ctx, "Recorded audio take added to timeline.");
        }
    }

    fn add_track(&mut self, track_type: TrackType, kind: InstrumentKind) {
        let color = TRACK_COLORS[self.project.tracks.len() % TRACK_COLORS.len()];
        let tid = self.uid();
        let cid = self.uid();
        let name = if track_type == TrackType::Audio {
            format!("Audio {}", self.project.tracks.len() + 1)
        } else {
            kind.label().to_string()
        };
        let clips = if track_type == TrackType::Audio {
            Vec::new()
        } else {
            vec![TimelineClip {
                id: cid,
                name: if track_type == TrackType::Drum { "Pattern 1".into() } else { "Clip 1".into() },
                clip_type: track_type,
                start_beat: 0.0,
                duration_beats: self.project.beats_per_bar as f32,
                notes: Vec::new(),
                audio_samples: Vec::new(),
                audio_sample_rate: 44100,
                peaks: Vec::new(),
                gain: 1.0,
            }]
        };
        self.project.tracks.push(Track {
            id: tid,
            name,
            track_type,
            color,
            volume: 0.82,
            pan: 0.0,
            muted: false,
            solo: false,
            armed: track_type == TrackType::Audio,
            instrument: InstrumentParams::default_for(kind),
            effects: TrackEffects::default(),
            sends: crate::model::TrackSends::default(),
            automation: Vec::new(),
            clips,
        });
        self.selected_track_id = Some(tid);
        self.selected_clip_id = if track_type == TrackType::Audio { None } else { Some(cid) };
    }

    fn delete_selected_clip(&mut self) {
        let (Some(tid), Some(cid)) = (self.selected_track_id, self.selected_clip_id) else {
            return;
        };
        if let Some(tr) = self.project.tracks.iter_mut().find(|t| t.id == tid) {
            tr.clips.retain(|c| c.id != cid);
        }
        self.selected_clip_id = None;
    }

    fn duplicate_selected_clip(&mut self) {
        let (Some(tid), Some(cid)) = (self.selected_track_id, self.selected_clip_id) else {
            return;
        };
        let mut new_cid = 0;
        let mut copy_opt = None;
        if let Some(tr) = self.project.tracks.iter().find(|t| t.id == tid) {
            if let Some(c) = tr.clips.iter().find(|c| c.id == cid) {
                let mut cloned = c.clone();
                new_cid = self.uid();
                cloned.id = new_cid;
                cloned.start_beat += cloned.duration_beats;
                for n in &mut cloned.notes {
                    n.id = self.uid();
                }
                copy_opt = Some(cloned);
            }
        }
        if let Some(copy) = copy_opt {
            if let Some(tr) = self.project.tracks.iter_mut().find(|t| t.id == tid) {
                tr.clips.push(copy);
                self.selected_clip_id = Some(new_cid);
            }
        }
    }

    fn split_selected_clip(&mut self, playhead: f32) {
        let (Some(tid), Some(cid)) = (self.selected_track_id, self.selected_clip_id) else {
            return;
        };
        let right_id = self.uid();
        if let Some(tr) = self.project.tracks.iter_mut().find(|t| t.id == tid) {
            if let Some(idx) = tr.clips.iter().position(|c| c.id == cid) {
                let clip = &tr.clips[idx];
                let clip_end = clip.start_beat + clip.duration_beats;
                if playhead <= clip.start_beat + 0.25 || playhead >= clip_end - 0.25 {
                    return;
                }
                let left_dur = playhead - clip.start_beat;
                let right_dur = clip_end - playhead;
                let mut left = clip.clone();
                let mut right = clip.clone();
                left.duration_beats = left_dur;
                left.notes.retain(|n| n.start_beat < left_dur);
                right.id = right_id;
                right.name = format!("{} (2)", clip.name);
                right.start_beat = playhead;
                right.duration_beats = right_dur;
                right.notes = clip
                    .notes
                    .iter()
                    .filter(|n| n.start_beat >= left_dur)
                    .map(|n| {
                        let mut m = n.clone();
                        m.start_beat -= left_dur;
                        m
                    })
                    .collect();
                tr.clips[idx] = left;
                tr.clips.insert(idx + 1, right);
                self.selected_clip_id = Some(right_id);
            }
        }
    }

    fn draw_fader(
        ui: &mut egui::Ui,
        value: &mut f32,
        default_val: f32,
        height: f32,
        color: Color32,
        pal: Palette,
    ) {
        let size = Vec2::new(26.0, height);
        let (rect, resp) = ui.allocate_exact_size(size, Sense::click_and_drag());
        let pad_y = 6.0;
        let top = rect.top() + pad_y;
        let bot = rect.bottom() - pad_y;
        let travel = (bot - top).max(1.0);

        if resp.double_clicked() {
            *value = default_val;
        } else if resp.dragged() || resp.clicked() {
            if let Some(pos) = resp.interact_pointer_pos() {
                let norm = ((bot - pos.y) / travel).clamp(0.0, 1.0);
                *value = (norm * 1.25).clamp(0.0, 1.25);
            }
        }

        let painter = ui.painter();
        let cx = rect.center().x;

        // 0 dB unity detent line (1.0 / 1.25 = 0.8)
        let unity_y = bot - travel * 0.8;
        painter.line_segment(
            [Pos2::new(rect.left() + 2.0, unity_y), Pos2::new(rect.right() - 2.0, unity_y)],
            Stroke::new(1.0, pal.text_secondary),
        );

        // Recessed track slot
        let slot = Rect::from_min_max(Pos2::new(cx - 2.0, top), Pos2::new(cx + 2.0, bot));
        painter.rect_filled(slot, Rounding::same(2.0), pal.sunken);
        painter.rect_stroke(slot, Rounding::same(2.0), Stroke::new(1.0, pal.border));

        // Active volume fill
        let pct = (*value / 1.25).clamp(0.0, 1.0);
        let cap_y = bot - travel * pct;
        let fill = Rect::from_min_max(Pos2::new(cx - 2.0, cap_y), Pos2::new(cx + 2.0, bot));
        painter.rect_filled(fill, Rounding::same(2.0), color);

        // Machined fader cap
        let cap = Rect::from_center_size(Pos2::new(cx, cap_y), Vec2::new(20.0, 10.0));
        painter.rect_filled(cap, Rounding::same(2.5), pal.elevated);
        painter.rect_stroke(
            cap,
            Rounding::same(2.5),
            Stroke::new(1.0, if resp.dragged() { color } else { pal.border_strong }),
        );
        painter.line_segment(
            [Pos2::new(cap.left() + 4.0, cap_y), Pos2::new(cap.right() - 4.0, cap_y)],
            Stroke::new(1.5, color),
        );
    }

    fn draw_meter_fader(
        ui: &mut egui::Ui,
        id_salt: impl std::hash::Hash,
        value: &mut f32,
        default_val: f32,
        level_l: f32,
        level_r: f32,
        stereo: bool,
        height: f32,
        color: Color32,
        pal: Palette,
    ) {
        let min_db = -60.0_f32;
        let max_db = 3.0_f32;
        let db_range = max_db - min_db;
        let max_gain = 10.0_f32.powf(max_db / 20.0);
        let db_to_norm = |db: f32| -> f32 {
            if db <= min_db {
                0.0
            } else if db >= max_db {
                1.0
            } else {
                ((db - min_db) / db_range).powf(1.08)
            }
        };
        let gain_to_norm = |g: f32| -> f32 {
            if g <= 0.0008 {
                0.0
            } else {
                db_to_norm(20.0 * g.log10())
            }
        };
        let norm_to_gain = |n: f32| -> f32 {
            let c = n.clamp(0.0, 1.0);
            if c <= 0.001 {
                0.0
            } else {
                let db = min_db + c.powf(1.0 / 1.08) * db_range;
                10.0_f32.powf(db / 20.0).clamp(0.0, max_gain)
            }
        };

        let meter_w = if stereo { 14.0 } else { 11.0 };
        let total_w = meter_w + 28.0;
        let clip_h = 4.0;
        let (rect, resp) = ui.allocate_exact_size(Vec2::new(total_w, height), Sense::click_and_drag());
        let bar_top = rect.top() + clip_h + 2.0;
        let bar_bot = rect.bottom();
        let usable_h = (bar_bot - bar_top).max(8.0);

        if resp.double_clicked() {
            *value = default_val;
        } else if resp.dragged() || resp.clicked() {
            if let Some(pos) = resp.interact_pointer_pos() {
                let n = ((bar_bot - pos.y) / usable_h).clamp(0.0, 1.0);
                *value = norm_to_gain(n);
            }
        }

        let painter = ui.painter();
        let is_active = resp.dragged() || resp.hovered();
        let housing = Rect::from_min_size(rect.min, Vec2::new(meter_w + 2.0, height));
        if is_active {
            let glow_alpha = if resp.dragged() { 0.34 } else { 0.18 };
            painter.rect_stroke(
                housing.expand(2.0),
                Rounding::same(3.5),
                Stroke::new(3.0, color.linear_multiply(glow_alpha)),
            );
            painter.rect_stroke(
                housing.expand(1.0),
                Rounding::same(2.8),
                Stroke::new(1.5, color.linear_multiply(if resp.dragged() { 0.5 } else { 0.28 })),
            );
        }
        painter.rect_filled(housing, Rounding::same(2.0), pal.sunken);
        painter.rect_stroke(
            housing,
            Rounding::same(2.0),
            Stroke::new(1.0, if is_active { color.linear_multiply(0.85) } else { pal.border }),
        );

        let seg_step = 3.5_f32;
        let seg_h = seg_step - 1.05;
        let seg_color = |pos: f32| -> Color32 {
            if pos >= 0.94 {
                pal.meter_high
            } else if pos >= 0.78 {
                pal.meter_mid
            } else {
                pal.meter_low
            }
        };

        let draw_bar = |x: f32, bw: f32, lvl: f32| {
            let clip_r = Rect::from_min_size(Pos2::new(x, rect.top() + 1.0), Vec2::new(bw, clip_h - 1.0));
            painter.rect_filled(clip_r, Rounding::same(1.0), if lvl >= 0.994 { pal.meter_high } else { pal.sunken });
            let n = gain_to_norm(lvl);
            let mut y = bar_bot - seg_h;
            while y >= bar_top {
                let pos = ((bar_bot - (y + seg_h * 0.5)) / usable_h).clamp(0.0, 1.0);
                let col = if pos <= n && n > 0.002 {
                    seg_color(pos)
                } else {
                    pal.text_muted.linear_multiply(0.14)
                };
                painter.rect_filled(Rect::from_min_size(Pos2::new(x + 0.3, y), Vec2::new(bw - 0.6, seg_h)), Rounding::same(0.5), col);
                y -= seg_step;
            }
        };

        if stereo {
            draw_bar(rect.left() + 1.0, 6.0, level_l);
            draw_bar(rect.left() + 9.0, 6.0, level_r);
        } else {
            draw_bar(rect.left() + 1.0, 11.0, level_l.max(level_r));
        }

        // Right-side Ableton dB scale ticks (0, 12, 24, 36, 48, 60)
        let tick_x = rect.left() + meter_w + 4.0;
        for db in [0.0_f32, -12.0, -24.0, -36.0, -48.0, -60.0] {
            let n = db_to_norm(db);
            let ty = bar_bot - n * usable_h;
            let tick_col = if db == 0.0 { pal.text } else { pal.text_muted };
            painter.line_segment([Pos2::new(tick_x, ty), Pos2::new(tick_x + 3.5, ty)], Stroke::new(1.0, tick_col));
            painter.text(
                Pos2::new(tick_x + 6.5, ty),
                egui::Align2::LEFT_CENTER,
                format!("{}", db.abs() as i32),
                egui::FontId::monospace(8.5),
                tick_col,
            );
        }

        // Triangular fader pointer riding next to the meter
        let gn = gain_to_norm(*value);
        let py = bar_bot - gn * usable_h;
        if is_active {
            painter.line_segment(
                [Pos2::new(housing.left(), py), Pos2::new(housing.right(), py)],
                Stroke::new(1.5, color.linear_multiply(if resp.dragged() { 0.85 } else { 0.55 })),
            );
        }
        let tip = Pos2::new(tick_x - 2.0, py);
        let tri = vec![
            tip,
            Pos2::new(tip.x + 8.0, py - 4.5),
            Pos2::new(tip.x + 8.0, py + 4.5),
        ];
        if is_active {
            let glow_tri = vec![
                Pos2::new(tip.x - 1.5, py),
                Pos2::new(tip.x + 9.5, py - 6.0),
                Pos2::new(tip.x + 9.5, py + 6.0),
            ];
            painter.add(egui::Shape::convex_polygon(
                glow_tri,
                color.linear_multiply(if resp.dragged() { 0.36 } else { 0.2 }),
                Stroke::NONE,
            ));
        }
        let ptr_col = if resp.dragged() {
            color
        } else if resp.hovered() {
            Color32::WHITE
        } else {
            pal.text
        };
        painter.add(egui::Shape::convex_polygon(tri, ptr_col, Stroke::new(1.0, Color32::from_rgb(12, 14, 18))));

        // Bottom editable dB readout pill (click to type exact dB)
        let base_id = ui.id().with(id_salt);
        let edit_id = base_id.with("db_edit");
        let text_id = base_id.with("db_text");
        let mut editing = ui.data(|d| d.get_temp::<bool>(edit_id).unwrap_or(false));
        let mut buf = ui.data(|d| d.get_temp::<String>(text_id).unwrap_or_default());

        ui.add_space(3.0);
        if editing {
            let te = ui.add_sized(
                Vec2::new(52.0, 17.0),
                egui::TextEdit::singleline(&mut buf).horizontal_align(Align::Center).font(egui::FontId::monospace(9.5)),
            );
            if te.lost_focus() {
                let raw = buf.trim().to_lowercase().replace("db", "");
                if raw == "-inf" || raw == "inf" || raw == "-" {
                    *value = 0.0;
                } else if let Ok(db) = raw.trim().parse::<f32>() {
                    *value = if db <= min_db { 0.0 } else { 10.0_f32.powf(db.clamp(min_db, max_db) / 20.0) };
                }
                editing = false;
            }
            ui.data_mut(|d| {
                d.insert_temp(edit_id, editing);
                d.insert_temp(text_id, buf);
            });
        } else {
            let label = if *value <= 0.0008 { "-Inf".to_string() } else { gain_to_db(*value) };
            let btn = ui.add_sized(
                Vec2::new(52.0, 17.0),
                egui::Button::new(RichText::new(label).monospace().size(9.5).color(pal.text))
                    .rounding(Rounding::same(9.0))
                    .fill(pal.sunken),
            );
            if btn.clicked() {
                buf = if *value <= 0.0008 { "-inf".into() } else { format!("{:.1}", 20.0 * value.log10()) };
                editing = true;
                ui.data_mut(|d| {
                    d.insert_temp(edit_id, editing);
                    d.insert_temp(text_id, buf);
                });
            }
        }
    }

    fn draw_meter(ui: &mut egui::Ui, level: f32, size: Vec2, vertical: bool, pal: Palette) {
        let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
        let painter = ui.painter();
        let db_norm = |lin: f32| -> f32 {
            if lin <= 0.0008 {
                0.0
            } else {
                let db = 20.0 * lin.log10();
                ((db + 60.0) / 63.0).clamp(0.0, 1.0).powf(1.08)
            }
        };
        let norm = db_norm(level);
        let is_clip = level >= 0.994;

        let seg_color = |pos: f32| -> Color32 {
            if pos >= 0.94 {
                pal.meter_high
            } else if pos >= 0.78 {
                pal.meter_mid
            } else {
                pal.meter_low
            }
        };

        if vertical {
            let clip_h = 3.5;
            let clip_rect = Rect::from_min_size(rect.min, Vec2::new(rect.width(), clip_h));
            painter.rect_filled(clip_rect, Rounding::same(1.0), if is_clip { pal.meter_high } else { pal.sunken });

            let bar_rect = Rect::from_min_max(Pos2::new(rect.left(), rect.top() + clip_h + 2.0), rect.max);
            painter.rect_filled(bar_rect, Rounding::same(1.5), pal.sunken);

            let seg_step = 3.5_f32;
            let seg_h = 2.4_f32;
            let usable_h = bar_rect.height().max(1.0);
            let mut y = bar_rect.bottom() - seg_h;
            while y >= bar_rect.top() {
                let cell_top = y.max(bar_rect.top());
                let cell_h = (seg_h).min(bar_rect.bottom() - cell_top);
                if cell_h > 0.5 {
                    let pos = (bar_rect.bottom() - (cell_top + cell_h * 0.5)) / usable_h;
                    let cell = Rect::from_min_size(Pos2::new(bar_rect.left() + 0.4, cell_top), Vec2::new((bar_rect.width() - 0.8).max(1.0), cell_h));
                    if pos <= norm && norm > 0.002 {
                        let base = seg_color(pos);
                        let is_crest = (norm - pos) < (seg_step / usable_h) * 1.4;
                        let alpha = if is_crest { 255 } else { 225 };
                        painter.rect_filled(cell, Rounding::same(0.8), Color32::from_rgba_unmultiplied(base.r(), base.g(), base.b(), alpha));
                    } else {
                        painter.rect_filled(cell, Rounding::same(0.8), Color32::from_rgba_unmultiplied(pal.text_muted.r(), pal.text_muted.g(), pal.text_muted.b(), 26));
                    }
                }
                y -= seg_step;
            }
            if norm > 0.015 {
                let tip_y = bar_rect.bottom() - norm * usable_h;
                painter.line_segment(
                    [Pos2::new(bar_rect.left(), tip_y), Pos2::new(bar_rect.right(), tip_y)],
                    Stroke::new(1.2, if is_clip { pal.meter_high } else { pal.text }),
                );
            }
        } else {
            let clip_w = 3.0;
            let bar_rect = Rect::from_min_max(rect.min, Pos2::new((rect.right() - clip_w - 2.0).max(rect.left() + 4.0), rect.bottom()));
            let clip_rect = Rect::from_min_max(Pos2::new(bar_rect.right() + 2.0, rect.top()), rect.max);
            painter.rect_filled(clip_rect, Rounding::same(1.0), if is_clip { pal.meter_high } else { pal.sunken });
            painter.rect_filled(bar_rect, Rounding::same(1.2), pal.sunken);

            let seg_step = 3.2_f32;
            let seg_w = 2.2_f32;
            let usable_w = bar_rect.width().max(1.0);
            let mut x = bar_rect.left();
            while x <= bar_rect.right() - 0.8 {
                let cw = seg_w.min(bar_rect.right() - x);
                let pos = (x + cw * 0.5 - bar_rect.left()) / usable_w;
                let cell = Rect::from_min_size(Pos2::new(x, bar_rect.top() + 0.3), Vec2::new(cw, (bar_rect.height() - 0.6).max(1.0)));
                if pos <= norm && norm > 0.002 {
                    let base = seg_color(pos);
                    let is_crest = (norm - pos) < (seg_step / usable_w) * 1.6;
                    let alpha = if is_crest { 255 } else { 225 };
                    painter.rect_filled(cell, Rounding::same(0.6), Color32::from_rgba_unmultiplied(base.r(), base.g(), base.b(), alpha));
                } else {
                    painter.rect_filled(cell, Rounding::same(0.6), Color32::from_rgba_unmultiplied(pal.text_muted.r(), pal.text_muted.g(), pal.text_muted.b(), 26));
                }
                x += seg_step;
            }
        }
    }

    fn render_transport(&mut self, ctx: &egui::Context, pal: Palette, meter_playhead: f32, is_playing: bool, is_recording: bool, master_peak: f32) {
        egui::TopBottomPanel::top("transport_bar")
            .exact_height(46.0)
            .frame(egui::Frame::none().fill(pal.surface).stroke(Stroke::new(1.0, pal.border)).inner_margin(egui::Margin::symmetric(12.0, 6.0)))
            .show(ctx, |ui| {
                ui.horizontal_centered(|ui| {
                    // Hexa geometric hexagon logo + dropdown menu (Project & Export)
                    let (logo_rect, _) = ui.allocate_exact_size(Vec2::splat(20.0), Sense::hover());
                    let c = logo_rect.center();
                    let r_out = 9.0;
                    let hex_pts = |radius: f32| -> Vec<Pos2> {
                        (0..6)
                            .map(|i| {
                                let ang = (i as f32 * 60.0 - 90.0).to_radians();
                                Pos2::new(c.x + radius * ang.cos(), c.y + radius * ang.sin())
                            })
                            .collect()
                    };
                    ui.painter().add(egui::Shape::convex_polygon(
                        hex_pts(r_out),
                        Color32::from_rgba_unmultiplied(pal.accent.r(), pal.accent.g(), pal.accent.b(), 46),
                        Stroke::new(1.6, pal.accent),
                    ));
                    ui.painter().add(egui::Shape::convex_polygon(
                        hex_pts(4.6),
                        pal.accent,
                        Stroke::NONE,
                    ));
                    ui.menu_button(
                        RichText::new("Hexa ▾").size(15.0).strong().color(pal.text),
                        |ui| {
                            ui.label(
                                RichText::new(concat!("HEXA STUDIO · v", env!("CARGO_PKG_VERSION")))
                                    .size(9.5)
                                    .color(pal.text_muted),
                            );
                            ui.separator();
                            if ui.button("Project…").clicked() {
                                self.show_project = true;
                                ui.close_menu();
                            }
                            if ui.button("Import Audio…").clicked() {
                                self.show_project = true;
                                ui.close_menu();
                            }
                            if ui.button("Export WAV…").clicked() {
                                self.show_export = true;
                                ui.close_menu();
                            }
                            ui.separator();
                            if ui.button("Customize Interface…").clicked() {
                                self.show_customize = true;
                                ui.close_menu();
                            }
                        },
                    );
                    ui.separator();
                    ui.add(egui::TextEdit::singleline(&mut self.project.name).desired_width(135.0));

                    ui.add_space(16.0);

                    if ui.button("⏮").clicked() {
                        if is_recording {
                            self.finish_audio_recording(ctx);
                        }
                        self.audio.stop();
                    }

                    let play_btn = egui::Button::new(
                        RichText::new(if is_playing { "■" } else { "▶" })
                            .color(if is_playing { pal.accent_contrast } else { pal.text }),
                    )
                    .fill(if is_playing { pal.accent } else { pal.elevated });
                    if ui.add(play_btn).clicked() {
                        if is_playing {
                            if is_recording {
                                self.finish_audio_recording(ctx);
                            }
                            self.audio.pause();
                        } else {
                            self.audio.play();
                        }
                    }

                    let rec_btn = egui::Button::new(
                        RichText::new("●").color(if is_recording { Color32::WHITE } else { pal.rec }),
                    )
                    .fill(if is_recording { pal.rec } else { pal.elevated });
                    if ui.add(rec_btn).clicked() {
                        self.toggle_record(ctx);
                    }

                    ui.add_space(6.0);
                    ui.toggle_value(&mut self.project.loop_enabled, "Loop");

                    // Metronome toggle button with vector pyramid metronome icon
                    let (metro_rect, metro_resp) = ui.allocate_exact_size(Vec2::splat(24.0), Sense::click());
                    let metro_on = self.prefs.metronome_enabled;
                    let metro_bg = if metro_on {
                        Color32::from_rgba_unmultiplied(pal.accent.r(), pal.accent.g(), pal.accent.b(), 38)
                    } else if metro_resp.hovered() {
                        pal.elevated
                    } else {
                        Color32::TRANSPARENT
                    };
                    let metro_fg = if metro_on { pal.accent } else { pal.text_muted };
                    let metro_stroke = if metro_on { Stroke::new(1.0, pal.accent) } else { Stroke::NONE };
                    ui.painter().rect(metro_rect, Rounding::same(4.0), metro_bg, metro_stroke);
                    let mc = metro_rect.center();
                    let body = vec![
                        Pos2::new(mc.x - 2.4, mc.y - 6.8),
                        Pos2::new(mc.x + 2.4, mc.y - 6.8),
                        Pos2::new(mc.x + 5.8, mc.y + 6.4),
                        Pos2::new(mc.x - 5.8, mc.y + 6.4),
                    ];
                    ui.painter().add(egui::Shape::closed_line(body, Stroke::new(1.4, metro_fg)));
                    ui.painter().line_segment(
                        [Pos2::new(mc.x - 4.3, mc.y + 3.2), Pos2::new(mc.x + 4.3, mc.y + 3.2)],
                        Stroke::new(1.1, Color32::from_rgba_unmultiplied(metro_fg.r(), metro_fg.g(), metro_fg.b(), 140)),
                    );
                    let arm_tip = if metro_on {
                        Pos2::new(mc.x + 5.6, mc.y - 5.2)
                    } else {
                        Pos2::new(mc.x + 3.8, mc.y - 3.8)
                    };
                    let arm_base = Pos2::new(mc.x, mc.y + 3.2);
                    ui.painter().line_segment([arm_base, arm_tip], Stroke::new(1.5, metro_fg));
                    let wt = Pos2::new(
                        arm_base.x + (arm_tip.x - arm_base.x) * 0.58,
                        arm_base.y + (arm_tip.y - arm_base.y) * 0.58,
                    );
                    ui.painter().circle_filled(wt, 1.8, metro_fg);
                    if metro_resp.on_hover_text("Toggle metronome click (M)").clicked() {
                        self.prefs.metronome_enabled = !self.prefs.metronome_enabled;
                    }

                    // Project Key selector alongside Loop & Metronome
                    const NOTE_LABELS: [&str; 12] = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
                    let key_root_idx = (self.project.key_root as usize) % 12;
                    let key_label = format!("{} {}", NOTE_LABELS[key_root_idx], self.project.scale_id.short());
                    ui.menu_button(
                        RichText::new(key_label).monospace().strong().color(pal.text),
                        |ui| {
                            ui.label(RichText::new("PROJECT KEY").size(9.5).color(pal.text_muted));
                            ui.separator();
                            ui.horizontal_wrapped(|ui| {
                                for (idx, note) in NOTE_LABELS.iter().enumerate() {
                                    let active = (self.project.key_root as usize) % 12 == idx;
                                    if ui.selectable_label(active, *note).clicked() {
                                        self.project.key_root = idx as u8;
                                    }
                                }
                            });
                            ui.separator();
                            for (sc, label) in [
                                (ScaleId::Major, "Major"),
                                (ScaleId::Minor, "Minor"),
                                (ScaleId::HarmonicMinor, "Harmonic Minor"),
                                (ScaleId::Dorian, "Dorian"),
                                (ScaleId::Mixolydian, "Mixolydian"),
                                (ScaleId::PentatonicMajor, "Pentatonic Major"),
                                (ScaleId::PentatonicMinor, "Pentatonic Minor"),
                                (ScaleId::Chromatic, "Chromatic"),
                            ] {
                                if ui.selectable_label(self.project.scale_id == sc, label).clicked() {
                                    self.project.scale_id = sc;
                                    ui.close_menu();
                                }
                            }
                        },
                    );

                    // Bar.Beat.Tick readout
                    let bpb = self.project.beats_per_bar.max(1) as f32;
                    let bar = (meter_playhead / bpb).floor() as u32 + 1;
                    let beat = (meter_playhead % bpb).floor() as u32 + 1;
                    let tick = ((meter_playhead % 1.0) * 4.0).floor() as u32 + 1;
                    ui.add_space(8.0);
                    egui::Frame::none()
                        .fill(pal.sunken)
                        .stroke(Stroke::new(1.0, pal.border))
                        .rounding(Rounding::same(4.0))
                        .inner_margin(egui::Margin::symmetric(8.0, 3.0))
                        .show(ui, |ui| {
                            ui.label(
                                RichText::new(format!("{bar:02}.{beat}.{tick}"))
                                    .monospace()
                                    .strong()
                                    .color(pal.text),
                            );
                        });

                    ui.add(
                        egui::DragValue::new(&mut self.project.bpm)
                            .range(40.0..=240.0)
                            .speed(0.5)
                            .suffix(" BPM"),
                    );

                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if ui.button("Customize").clicked() {
                            self.show_customize = true;
                        }
                        ui.toggle_value(&mut self.prefs.show_bottom_dock, "Dock");
                        Self::draw_meter(ui, master_peak, Vec2::new(68.0, 8.0), false, pal);
                    });
                });
            });
    }

    fn render_timeline(&mut self, ctx: &egui::Context, pal: Palette, playhead: f32, peaks: &std::collections::HashMap<u64, f32>, input_level: f32) {
        let row_h = match self.prefs.density {
            DensityId::Compact => 52.0,
            DensityId::Standard => 68.0,
            DensityId::Spacious => 84.0,
        };
        let px_per_beat = self.prefs.zoom_x;
        let bpb = self.project.beats_per_bar.max(1) as f32;
        let furthest_clip_end = self
            .project
            .tracks
            .iter()
            .flat_map(|t| t.clips.iter())
            .map(|c| c.start_beat + c.duration_beats)
            .fold(0.0_f32, f32::max);
        let furthest_bar = (furthest_clip_end / bpb).ceil() as u32;
        let loop_bar = if self.project.loop_enabled { (self.project.loop_end_beat / bpb).ceil() as u32 } else { 0 };
        let is_recording = self.audio.meter_snapshot().is_recording;
        let playhead_bar = ((playhead + if is_recording { bpb * 8.0 } else { bpb * 2.0 }) / bpb).ceil() as u32;
        let adaptive_bars = self.project.total_bars.max(16).max(furthest_bar + 4).max(loop_bar + 2).max(playhead_bar);
        let total_beats = adaptive_bars as f32 * bpb;
        let timeline_w = (total_beats * px_per_beat + 80.0).max(900.0);

        egui::CentralPanel::default()
            .frame(egui::Frame::none().fill(pal.canvas))
            .show(ctx, |ui| {
                // Split Track Headers + Scrollable Lanes (right-click empty space/headers to Add Track, clips for Edit/Split/Duplicate/Delete)
                let mut track_to_delete: Option<u64> = None;
                let mut pending_add_track: Option<(TrackType, InstrumentKind)> = None;
                let mut pending_clip_action: Option<&str> = None;
                ScrollArea::vertical().id_salt("timeline_v").show(ui, |ui| {
                    ui.horizontal_top(|ui| {
                        // Left Headers
                        ui.vertical(|ui| {
                            ui.set_width(220.0);
                            let (hdr_top, hdr_resp) = ui.allocate_exact_size(Vec2::new(220.0, 26.0), Sense::click());
                            hdr_resp.context_menu(|ui| {
                                ui.label(RichText::new("ADD TRACK").size(9.5).color(pal.text_muted));
                                if ui.button("Audio / Recording").clicked() {
                                    pending_add_track = Some((TrackType::Audio, InstrumentKind::PolySynth));
                                    ui.close_menu();
                                }
                                ui.separator();
                                for kind in InstrumentKind::ALL {
                                    if ui.button(kind.label()).clicked() {
                                        let tt = if kind == InstrumentKind::DrumKit { TrackType::Drum } else { TrackType::Midi };
                                        pending_add_track = Some((tt, kind));
                                        ui.close_menu();
                                    }
                                }
                            });
                            ui.painter().rect_filled(hdr_top, Rounding::ZERO, pal.surface);
                            ui.painter().text(
                                hdr_top.left_center() + Vec2::new(10.0, 0.0),
                                egui::Align2::LEFT_CENTER,
                                format!("Tracks ({})", self.project.tracks.len()),
                                egui::FontId::proportional(11.0),
                                pal.text_muted,
                            );

                            for tr in &mut self.project.tracks {
                                let is_sel = self.selected_track_id == Some(tr.id);
                                let is_exp = self.expanded_tracks.contains(&tr.id);
                                let cur_h = if is_exp { row_h + 78.0 } else { row_h };
                                let bg = if is_sel { pal.elevated } else { pal.surface };
                                let frame = egui::Frame::none()
                                    .fill(bg)
                                    .stroke(Stroke::new(1.0, if is_exp { pal.border_strong } else { pal.border }))
                                    .inner_margin(egui::Margin::symmetric(8.0, 6.0));
                                let resp = frame.show(ui, |ui| {
                                    ui.set_width(204.0);
                                    ui.set_height(cur_h - 14.0);
                                    ui.horizontal(|ui| {
                                        if ui.small_button(if is_exp { "▾" } else { "▸" }).on_hover_text("Expand track options").clicked() {
                                            if is_exp {
                                                self.expanded_tracks.remove(&tr.id);
                                            } else {
                                                self.expanded_tracks.insert(tr.id);
                                            }
                                        }
                                        let (dot, _) = ui.allocate_exact_size(Vec2::splat(8.0), Sense::hover());
                                        ui.painter().circle_filled(dot.center(), 4.0, Self::rgb(tr.color));
                                        ui.label(RichText::new(&tr.name).strong().size(12.0));
                                        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                            if ui.small_button("×").clicked() {
                                                track_to_delete = Some(tr.id);
                                            }
                                        });
                                    });
                                    ui.horizontal(|ui| {
                                        let arm_btn = egui::Button::new(
                                            RichText::new("R").size(10.0).color(if tr.armed { Color32::WHITE } else { pal.text_muted }),
                                        )
                                        .fill(if tr.armed { pal.rec } else { pal.sunken });
                                        if ui.add(arm_btn).clicked() {
                                            tr.armed = !tr.armed;
                                        }
                                        let m_btn = egui::Button::new(
                                            RichText::new("M").size(10.0).color(if tr.muted { Color32::WHITE } else { pal.text_secondary }),
                                        )
                                        .fill(if tr.muted { pal.mute } else { pal.sunken });
                                        if ui.add(m_btn).clicked() {
                                            tr.muted = !tr.muted;
                                        }
                                        let s_btn = egui::Button::new(
                                            RichText::new("S").size(10.0).color(if tr.solo { Color32::BLACK } else { pal.text_secondary }),
                                        )
                                        .fill(if tr.solo { pal.solo } else { pal.sunken });
                                        if ui.add(s_btn).clicked() {
                                            tr.solo = !tr.solo;
                                        }
                                        ui.add(egui::Slider::new(&mut tr.volume, 0.0..=1.25).show_value(false));
                                    });
                                    let lv = if tr.track_type == TrackType::Audio && tr.armed {
                                        peaks.get(&tr.id).copied().unwrap_or(0.0).max(input_level)
                                    } else {
                                        peaks.get(&tr.id).copied().unwrap_or(0.0)
                                    };
                                    Self::draw_meter(ui, lv, Vec2::new(196.0, 4.0), false, pal);

                                    if is_exp {
                                        ui.separator();
                                        ui.horizontal(|ui| {
                                            ui.label(RichText::new("Pan").size(10.0).color(pal.text_muted));
                                            ui.add(egui::Slider::new(&mut tr.pan, -1.0..=1.0).show_value(false));
                                            if ui.small_button(format!("{} dB", gain_to_db(tr.volume))).clicked() {
                                                tr.volume = 1.0;
                                            }
                                        });
                                        ui.horizontal(|ui| {
                                            ui.toggle_value(&mut tr.sends.reverb.enabled, "Rev");
                                            ui.add(egui::Slider::new(&mut tr.sends.reverb.amount, 0.0..=1.0).show_value(false));
                                        });
                                        ui.horizontal(|ui| {
                                            ui.toggle_value(&mut tr.sends.delay.enabled, "Dly");
                                            ui.add(egui::Slider::new(&mut tr.sends.delay.amount, 0.0..=1.0).show_value(false));
                                        });
                                    }
                                });
                                if resp.response.interact(Sense::click()).clicked() {
                                    self.selected_track_id = Some(tr.id);
                                    if !tr.clips.iter().any(|c| Some(c.id) == self.selected_clip_id) {
                                        self.selected_clip_id = tr.clips.first().map(|c| c.id);
                                    }
                                }
                            }
                        });

                        // Right Scrollable Canvas
                        ScrollArea::horizontal()
                            .id_salt("timeline_h")
                            .scroll_bar_visibility(egui::scroll_area::ScrollBarVisibility::AlwaysVisible)
                            .show(ui, |ui| {
                            let row_heights: Vec<f32> = self
                                .project
                                .tracks
                                .iter()
                                .map(|tr| if self.expanded_tracks.contains(&tr.id) { row_h + 78.0 } else { row_h })
                                .collect();
                            let total_h = 26.0 + row_heights.iter().sum::<f32>();
                            let (canvas_rect, canvas_resp) = ui.allocate_exact_size(Vec2::new(timeline_w, total_h), Sense::click_and_drag());
                            let painter = ui.painter().clone();

                            // Ruler background
                            let ruler_rect = Rect::from_min_size(canvas_rect.min, Vec2::new(timeline_w, 26.0));
                            painter.rect_filled(ruler_rect, Rounding::ZERO, pal.elevated);
                            if self.project.loop_enabled {
                                let lx = canvas_rect.left() + self.project.loop_start_beat * px_per_beat;
                                let lw = (self.project.loop_end_beat - self.project.loop_start_beat).max(0.5) * px_per_beat;
                                painter.rect_filled(
                                    Rect::from_min_size(Pos2::new(lx, ruler_rect.top()), Vec2::new(lw, 26.0)),
                                    Rounding::ZERO,
                                    Color32::from_rgba_unmultiplied(pal.accent.r(), pal.accent.g(), pal.accent.b(), 45),
                                );
                            }

                            // Click or drag ruler to smoothly scrub playhead (un-snapped)
                            if canvas_resp.clicked() || canvas_resp.dragged() {
                                if let Some(pos) = canvas_resp.interact_pointer_pos() {
                                    if pos.y <= ruler_rect.bottom() {
                                        let beat = ((pos.x - canvas_rect.left()) / px_per_beat).max(0.0);
                                        self.audio.seek(beat);
                                        ctx.request_repaint();
                                    }
                                }
                            }

                            // Grid lines & bar numbers (adaptive length)
                            for bar in 0..adaptive_bars {
                                let x = canvas_rect.left() + bar as f32 * bpb * px_per_beat;
                                painter.line_segment(
                                    [Pos2::new(x, canvas_rect.top()), Pos2::new(x, canvas_rect.bottom())],
                                    Stroke::new(1.0, pal.border_strong),
                                );
                                painter.text(
                                    Pos2::new(x + 4.0, canvas_rect.top() + 13.0),
                                    egui::Align2::LEFT_CENTER,
                                    format!("{}", bar + 1),
                                    egui::FontId::monospace(10.0),
                                    pal.text_secondary,
                                );
                            }

                            // Snapshot track lane geometry for cross-track hit testing & ghost rendering
                            let mut lane_geom: Vec<(u64, TrackType, [u8; 3], f32, f32)> = Vec::with_capacity(self.project.tracks.len());
                            {
                                let mut acc_y = canvas_rect.top() + 26.0;
                                for (row_idx, tr) in self.project.tracks.iter().enumerate() {
                                    let cur_h = row_heights[row_idx];
                                    lane_geom.push((tr.id, tr.track_type.clone(), tr.color, acc_y, cur_h));
                                    acc_y += cur_h;
                                }
                            }

                            // Track lanes & clips
                            let mut open_clip_editor = false;
                            let mut lane_click_clear: Option<u64> = None;
                            let mut started_drag: Option<ClipDragState> = None;
                            let mut active_clip_hit = false;

                            for (row_idx, tr) in self.project.tracks.iter().enumerate() {
                                let cur_h = row_heights[row_idx];
                                let y = lane_geom[row_idx].3;
                                let lane_rect = Rect::from_min_size(Pos2::new(canvas_rect.left(), y), Vec2::new(timeline_w, cur_h));

                                // Highlight drop target during cross-track clip drag
                                if let Some(ref drag) = self.clip_drag {
                                    let is_compat = tr.track_type == drag.clip_type;
                                    if drag.target_track_id == tr.id {
                                        let (bg, border) = if is_compat {
                                            (
                                                Color32::from_rgba_unmultiplied(pal.accent.r(), pal.accent.g(), pal.accent.b(), 30),
                                                pal.accent,
                                            )
                                        } else {
                                            (
                                                Color32::from_rgba_unmultiplied(239, 75, 83, 24),
                                                Color32::from_rgba_unmultiplied(239, 75, 83, 165),
                                            )
                                        };
                                        painter.rect_filled(lane_rect, Rounding::ZERO, bg);
                                        painter.rect_stroke(lane_rect, Rounding::ZERO, Stroke::new(1.0, border));
                                    } else if !is_compat {
                                        painter.rect_filled(
                                            lane_rect,
                                            Rounding::ZERO,
                                            Color32::from_rgba_unmultiplied(0, 0, 0, 32),
                                        );
                                    }
                                }

                                painter.line_segment(
                                    [Pos2::new(lane_rect.left(), lane_rect.bottom()), Pos2::new(lane_rect.right(), lane_rect.bottom())],
                                    Stroke::new(1.0, pal.border),
                                );

                                let col = Self::rgb(tr.color);
                                for clip in &tr.clips {
                                    let cx = canvas_rect.left() + clip.start_beat * px_per_beat;
                                    let cw = (clip.duration_beats * px_per_beat).max(20.0);
                                    let crect = Rect::from_min_size(Pos2::new(cx, y + 3.0), Vec2::new(cw, cur_h - 6.0));
                                    let is_csel = self.selected_clip_id == Some(clip.id);
                                    let is_dragging_this = self.clip_drag.as_ref().map(|d| d.clip_id == clip.id).unwrap_or(false);
                                    let alpha_scale = if is_dragging_this { 0.35 } else { 1.0 };
                                    let dim = |c: Color32, a: u8| {
                                        Color32::from_rgba_unmultiplied(c.r(), c.g(), c.b(), (a as f32 * alpha_scale) as u8)
                                    };

                                    painter.rect_filled(crect, Rounding::same(5.0), if is_csel { dim(pal.elevated, 255) } else { dim(pal.surface, 255) });
                                    painter.rect_filled(
                                        Rect::from_min_size(crect.min, Vec2::new(cw, 17.0)),
                                        Rounding::same(4.0),
                                        dim(col, if is_csel { 95 } else { 52 }),
                                    );
                                    painter.rect_stroke(
                                        crect,
                                        Rounding::same(5.0),
                                        Stroke::new(if is_csel { 1.7 } else { 1.0 }, dim(if is_csel { pal.text } else { col }, 255)),
                                    );
                                    if is_csel {
                                        painter.circle_filled(crect.min + Vec2::new(7.0, 8.5), 2.5, dim(pal.text, 255));
                                    }
                                    painter.text(
                                        crect.min + Vec2::new(if is_csel { 13.0 } else { 6.0 }, 8.5),
                                        egui::Align2::LEFT_CENTER,
                                        &clip.name,
                                        egui::FontId::proportional(10.0),
                                        dim(pal.text, 255),
                                    );

                                    // Mini preview inside clip
                                    let body = Rect::from_min_max(crect.min + Vec2::new(2.0, 19.0), crect.max - Vec2::new(2.0, 2.0));
                                    if clip.clip_type == TrackType::Audio && !clip.peaks.is_empty() {
                                        let step = (clip.peaks.len() / (cw as usize / 3).max(1)).max(1);
                                        for (i, &pk) in clip.peaks.iter().step_by(step).enumerate() {
                                            let bx = body.left() + i as f32 * 3.0;
                                            if bx > body.right() {
                                                break;
                                            }
                                            let bh = (pk * body.height() * 0.9).max(1.5);
                                            painter.line_segment(
                                                [Pos2::new(bx, body.center().y - bh * 0.5), Pos2::new(bx, body.center().y + bh * 0.5)],
                                                Stroke::new(1.5, dim(col, 255)),
                                            );
                                        }
                                    } else if !clip.notes.is_empty() {
                                        let min_p = clip.notes.iter().map(|n| n.pitch).min().unwrap_or(48) as f32 - 2.0;
                                        let max_p = clip.notes.iter().map(|n| n.pitch).max().unwrap_or(72) as f32 + 2.0;
                                        let span = (max_p - min_p).max(8.0);
                                        for n in &clip.notes {
                                            let nx = body.left() + (n.start_beat / clip.duration_beats.max(0.5)) * body.width();
                                            let nw = ((n.duration_beats / clip.duration_beats.max(0.5)) * body.width()).max(3.0);
                                            let ny = body.bottom() - ((n.pitch as f32 - min_p) / span) * body.height();
                                            painter.rect_filled(
                                                Rect::from_min_size(Pos2::new(nx, ny - 2.0), Vec2::new(nw, 3.0)),
                                                Rounding::same(1.0),
                                                dim(col, 255),
                                            );
                                        }
                                    }

                                    let hdr_rect = Rect::from_min_size(crect.min, Vec2::new(cw, 17.0));
                                    let body_hit_rect = Rect::from_min_max(Pos2::new(crect.left(), crect.top() + 17.0), crect.max);

                                    let hdr_resp = ui
                                        .interact(hdr_rect, egui::Id::new(("clip_hdr", clip.id)), Sense::click_and_drag())
                                        .on_hover_cursor(egui::CursorIcon::Grab);
                                    let body_resp = ui
                                        .interact(body_hit_rect, egui::Id::new(("clip_body", clip.id)), Sense::click_and_drag())
                                        .on_hover_cursor(egui::CursorIcon::Text);

                                    for resp in [&hdr_resp, &body_resp] {
                                        resp.context_menu(|ui| {
                                            self.selected_track_id = Some(tr.id);
                                            self.selected_clip_id = Some(clip.id);
                                            if ui.button("Open Editor").clicked() {
                                                open_clip_editor = true;
                                                ui.close_menu();
                                            }
                                            ui.separator();
                                            if ui.button("Split at Playhead").clicked() {
                                                pending_clip_action = Some("split");
                                                ui.close_menu();
                                            }
                                            if ui.button("Duplicate").clicked() {
                                                pending_clip_action = Some("dup");
                                                ui.close_menu();
                                            }
                                            ui.separator();
                                            if ui.button(RichText::new("Delete").color(Color32::from_rgb(240, 106, 113))).clicked() {
                                                pending_clip_action = Some("del");
                                                ui.close_menu();
                                            }
                                        });
                                    }

                                    if hdr_resp.hovered() {
                                        painter.rect_filled(hdr_rect, Rounding::same(4.0), dim(col, 32));
                                    }
                                    if hdr_resp.clicked() || hdr_resp.drag_started() {
                                        active_clip_hit = true;
                                        self.selected_track_id = Some(tr.id);
                                        self.selected_clip_id = Some(clip.id);
                                    }
                                    if hdr_resp.double_clicked() {
                                        active_clip_hit = true;
                                        self.selected_track_id = Some(tr.id);
                                        self.selected_clip_id = Some(clip.id);
                                        open_clip_editor = true;
                                    }
                                    if body_resp.clicked() || body_resp.dragged() {
                                        active_clip_hit = true;
                                        if let Some(pos) = body_resp.interact_pointer_pos() {
                                            let raw_beat = ((pos.x - canvas_rect.left()) / px_per_beat).max(0.0);
                                            self.audio.seek(raw_beat);
                                            ctx.request_repaint();
                                        }
                                    }
                                    if hdr_resp.drag_started() {
                                        let ptr_beat = hdr_resp
                                            .interact_pointer_pos()
                                            .map(|p| ((p.x - canvas_rect.left()) / px_per_beat).max(0.0))
                                            .unwrap_or(clip.start_beat);
                                        started_drag = Some(ClipDragState {
                                            source_track_id: tr.id,
                                            clip_id: clip.id,
                                            clip_name: clip.name.clone(),
                                            clip_type: clip.clip_type.clone(),
                                            duration_beats: clip.duration_beats,
                                            grab_offset_beats: (ptr_beat - clip.start_beat).max(0.0),
                                            target_track_id: tr.id,
                                            preview_beat: clip.start_beat,
                                            valid: true,
                                        });
                                    }
                                }
                            }

                            canvas_resp.context_menu(|ui| {
                                ui.label(RichText::new("ADD TRACK").size(9.5).color(pal.text_muted));
                                if ui.button("Audio / Recording").clicked() {
                                    pending_add_track = Some((TrackType::Audio, InstrumentKind::PolySynth));
                                    ui.close_menu();
                                }
                                ui.separator();
                                for kind in InstrumentKind::ALL {
                                    if ui.button(kind.label()).clicked() {
                                        let tt = if kind == InstrumentKind::DrumKit { TrackType::Drum } else { TrackType::Midi };
                                        pending_add_track = Some((tt, kind));
                                        ui.close_menu();
                                    }
                                }
                            });

                            if let Some(d) = started_drag {
                                self.clip_drag = Some(d);
                            }

                            // Click or drag empty lane area to select track, deselect clip, or deselect below last track
                            let mut lane_empty_below = false;
                            if !active_clip_hit && self.clip_drag.is_none() && (canvas_resp.clicked() || canvas_resp.dragged()) {
                                if let Some(pos) = canvas_resp.interact_pointer_pos() {
                                    if pos.y > ruler_rect.bottom() {
                                        let raw_beat = ((pos.x - canvas_rect.left()) / px_per_beat).max(0.0);
                                        self.audio.seek(raw_beat);
                                        ctx.request_repaint();
                                        let hit = lane_geom
                                            .iter()
                                            .find(|(_, _, _, ly, lh)| pos.y >= *ly && pos.y < *ly + *lh)
                                            .map(|(tid, _, _, _, _)| *tid);
                                        if let Some(tid) = hit {
                                            lane_click_clear = Some(tid);
                                        } else {
                                            lane_empty_below = true;
                                        }
                                    }
                                }
                            }
                            if let Some(tid) = lane_click_clear {
                                self.selected_track_id = Some(tid);
                                self.selected_clip_id = None;
                            } else if lane_empty_below {
                                self.selected_track_id = None;
                                self.selected_clip_id = None;
                            }

                            // Update & render active cross-track clip drag preview
                            let snap_beats = self.prefs.snap_beats;
                            let mut commit_drag: Option<(u64, u64, u64, f32, bool, TrackType)> = None;
                            if let Some(ref mut drag) = self.clip_drag {
                                let (ptr_pos, ptr_down) = ctx.input(|i| (i.pointer.hover_pos().or(i.pointer.interact_pos()), i.pointer.primary_down()));
                                if let Some(pos) = ptr_pos {
                                    let raw_beat = ((pos.x - canvas_rect.left()) / px_per_beat - drag.grab_offset_beats).max(0.0);
                                    let snapped = if snap_beats <= 0.0 {
                                        raw_beat.max(0.0)
                                    } else {
                                        ((raw_beat / snap_beats).round() * snap_beats).max(0.0)
                                    };
                                    drag.preview_beat = snapped.max(0.0);
                                    if let Some((tid, ttype, _, _, _)) = lane_geom
                                        .iter()
                                        .find(|(_, _, _, ly, lh)| pos.y >= *ly && pos.y < *ly + *lh)
                                        .or_else(|| {
                                            if pos.y < canvas_rect.top() + 26.0 {
                                                lane_geom.first()
                                            } else {
                                                lane_geom.last()
                                            }
                                        })
                                    {
                                        drag.target_track_id = *tid;
                                        drag.valid = *ttype == drag.clip_type;
                                    }
                                }

                                // Draw floating drag ghost
                                if let Some((_, _, tcol, ty, th)) = lane_geom.iter().find(|(tid, _, _, _, _)| *tid == drag.target_track_id) {
                                    let gx = canvas_rect.left() + drag.preview_beat * px_per_beat;
                                    let gw = (drag.duration_beats * px_per_beat).max(20.0);
                                    let grect = Rect::from_min_size(Pos2::new(gx, *ty + 3.0), Vec2::new(gw, *th - 6.0));
                                    let gcol = if drag.valid { Self::rgb(*tcol) } else { Color32::from_rgb(239, 75, 83) };
                                    painter.rect_filled(grect, Rounding::same(5.0), Color32::from_rgba_unmultiplied(gcol.r(), gcol.g(), gcol.b(), if drag.valid { 52 } else { 42 }));
                                    painter.rect_stroke(grect, Rounding::same(5.0), Stroke::new(1.5, gcol));
                                    painter.rect_filled(
                                        Rect::from_min_size(grect.min, Vec2::new(gw, 17.0)),
                                        Rounding::same(4.0),
                                        Color32::from_rgba_unmultiplied(gcol.r(), gcol.g(), gcol.b(), 105),
                                    );
                                    let type_hint = match drag.clip_type {
                                        TrackType::Midi => "MIDI only",
                                        TrackType::Drum => "Drum only",
                                        TrackType::Audio => "Audio only",
                                    };
                                    let label = if drag.valid {
                                        drag.clip_name.clone()
                                    } else {
                                        format!("{}  [{}]", drag.clip_name, type_hint)
                                    };
                                    painter.text(
                                        grect.min + Vec2::new(6.0, 8.5),
                                        egui::Align2::LEFT_CENTER,
                                        label,
                                        egui::FontId::proportional(10.0),
                                        pal.text,
                                    );
                                }

                                if !ptr_down {
                                    commit_drag = Some((
                                        drag.source_track_id,
                                        drag.target_track_id,
                                        drag.clip_id,
                                        drag.preview_beat,
                                        drag.valid,
                                        drag.clip_type.clone(),
                                    ));
                                }
                            }

                            if let Some((src_id, dst_id, cid, next_beat, valid, ctype)) = commit_drag {
                                self.clip_drag = None;
                                if valid {
                                    if src_id == dst_id {
                                        if let Some(tr) = self.project.tracks.iter_mut().find(|t| t.id == src_id) {
                                            if let Some(c) = tr.clips.iter_mut().find(|c| c.id == cid) {
                                                c.start_beat = next_beat;
                                            }
                                        }
                                    } else {
                                        let removed = self
                                            .project
                                            .tracks
                                            .iter_mut()
                                            .find(|t| t.id == src_id)
                                            .and_then(|tr| {
                                                tr.clips.iter().position(|c| c.id == cid).map(|idx| tr.clips.remove(idx))
                                            });
                                        if let Some(mut moved_clip) = removed {
                                            moved_clip.start_beat = next_beat;
                                            if let Some(dst) = self.project.tracks.iter_mut().find(|t| t.id == dst_id) {
                                                dst.clips.push(moved_clip);
                                                self.selected_track_id = Some(dst_id);
                                                self.selected_clip_id = Some(cid);
                                            }
                                        }
                                    }
                                    self.audio.sync_project(&self.project, self.prefs.metronome_enabled);
                                } else {
                                    let kind = match ctype {
                                        TrackType::Midi => "MIDI",
                                        TrackType::Drum => "Drum",
                                        TrackType::Audio => "Audio",
                                    };
                                    self.toast(ctx, format!("{} patterns can only move to {} tracks", kind, kind));
                                }
                            }

                            if open_clip_editor {
                                self.prefs.show_bottom_dock = true;
                                self.dock_tab = DockTab::Editor;
                            }

                            // Symmetrical centered playhead marker (cap + hairline)
                            let px = canvas_rect.left() + playhead * px_per_beat;
                            let top_y = canvas_rect.top();
                            painter.line_segment(
                                [Pos2::new(px, top_y + 10.0), Pos2::new(px, canvas_rect.bottom())],
                                Stroke::new(3.5, pal.accent.linear_multiply(0.22)),
                            );
                            painter.line_segment(
                                [Pos2::new(px, top_y + 10.0), Pos2::new(px, canvas_rect.bottom())],
                                Stroke::new(1.2, pal.accent),
                            );
                            let cap = vec![
                                Pos2::new(px - 6.0, top_y + 0.5),
                                Pos2::new(px + 6.0, top_y + 0.5),
                                Pos2::new(px + 6.0, top_y + 5.5),
                                Pos2::new(px, top_y + 11.2),
                                Pos2::new(px - 6.0, top_y + 5.5),
                            ];
                            painter.add(egui::Shape::convex_polygon(
                                cap,
                                pal.accent,
                                Stroke::new(1.0, Color32::from_rgba_unmultiplied(255, 255, 255, 75)),
                            ));
                            painter.line_segment(
                                [Pos2::new(px, top_y + 2.0), Pos2::new(px, top_y + 8.5)],
                                Stroke::new(1.0, Color32::from_rgba_unmultiplied(255, 255, 255, 110)),
                            );
                        });
                    });
                });

                if let Some((tt, kind)) = pending_add_track {
                    self.add_track(tt, kind);
                }
                match pending_clip_action {
                    Some("split") => self.split_selected_clip(playhead),
                    Some("dup") => self.duplicate_selected_clip(),
                    Some("del") => self.delete_selected_clip(),
                    _ => {}
                }

                if let Some(del_id) = track_to_delete {
                    if self.project.tracks.len() > 1 {
                        self.project.tracks.retain(|t| t.id != del_id);
                        if self.selected_track_id == Some(del_id) {
                            self.selected_track_id = self.project.tracks.first().map(|t| t.id);
                            self.selected_clip_id = None;
                        }
                    }
                }

                // Floating bottom-right Snap & Zoom capsule (adapts automatically when bottom dock resizes)
                let panel_max = ui.max_rect().max;
                egui::Area::new(egui::Id::new("floating_snap_zoom_hud"))
                    .order(egui::Order::Foreground)
                    .fixed_pos(Pos2::new(panel_max.x - 246.0, panel_max.y - 42.0))
                    .show(ctx, |ui| {
                        egui::Frame::none()
                            .fill(pal.elevated.linear_multiply(0.92))
                            .stroke(Stroke::new(1.0, pal.border_strong))
                            .rounding(Rounding::same(16.0))
                            .inner_margin(egui::Margin::symmetric(10.0, 5.0))
                            .show(ui, |ui| {
                                ui.horizontal(|ui| {
                                    ui.spacing_mut().item_spacing.x = 6.0;
                                    ui.label(RichText::new("SNAP").size(9.5).color(pal.text_muted));
                                    egui::ComboBox::from_id_salt("snap_cb")
                                        .width(58.0)
                                        .selected_text({
                                            let sb = self.prefs.snap_beats;
                                            if sb <= 0.001 {
                                                "Off"
                                            } else if (sb - 1.0).abs() < 0.01 {
                                                "1/4"
                                            } else if (sb - 0.5).abs() < 0.01 {
                                                "1/8"
                                            } else if (sb - 0.25).abs() < 0.01 {
                                                "1/16"
                                            } else {
                                                "1 Bar"
                                            }
                                        })
                                        .show_ui(ui, |ui| {
                                            ui.selectable_value(&mut self.prefs.snap_beats, 0.0, "Off");
                                            ui.selectable_value(&mut self.prefs.snap_beats, bpb, "1 Bar");
                                            ui.selectable_value(&mut self.prefs.snap_beats, 1.0, "1/4");
                                            ui.selectable_value(&mut self.prefs.snap_beats, 0.5, "1/8");
                                            ui.selectable_value(&mut self.prefs.snap_beats, 0.25, "1/16");
                                        });
                                    ui.separator();
                                    if ui.small_button("−").clicked() {
                                        self.prefs.zoom_x = (self.prefs.zoom_x - 10.0).max(26.0);
                                    }
                                    ui.add_sized(
                                        Vec2::new(62.0, 14.0),
                                        egui::Slider::new(&mut self.prefs.zoom_x, 26.0..=120.0).show_value(false),
                                    );
                                    if ui.small_button("+").clicked() {
                                        self.prefs.zoom_x = (self.prefs.zoom_x + 10.0).min(120.0);
                                    }
                                });
                            });
                    });
            });
    }

    fn render_bottom_dock(
        &mut self,
        ctx: &egui::Context,
        pal: Palette,
        peaks: &std::collections::HashMap<u64, f32>,
        send_rev_peak: f32,
        send_dly_peak: f32,
        peak_l: f32,
        peak_r: f32,
    ) {
        let anim_t = ctx.animate_bool_with_time(
            egui::Id::new("studio_dock_anim"),
            self.prefs.show_bottom_dock,
            0.26,
        );
        let eased = 1.0 - (1.0 - anim_t).powi(3);
        if anim_t <= 0.005 {
            egui::TopBottomPanel::bottom("master_bar_compact")
                .exact_height(32.0)
                .frame(
                    egui::Frame::none()
                        .fill(pal.surface)
                        .stroke(Stroke::new(1.0, pal.border))
                        .inner_margin(egui::Margin::symmetric(14.0, 6.0)),
                )
                .show(ctx, |ui| {
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        ui.vertical(|ui| {
                            ui.spacing_mut().item_spacing.y = 3.0;
                            Self::draw_meter(ui, peak_l, Vec2::new(190.0, 4.0), false, pal);
                            Self::draw_meter(ui, peak_r, Vec2::new(190.0, 4.0), false, pal);
                        });
                    });
                });
            return;
        }
        let target_h = 32.0 + (self.prefs.bottom_dock_height - 32.0) * eased;
        let is_settling = anim_t < 0.995;
        let panel = if is_settling {
            egui::TopBottomPanel::bottom("studio_dock")
                .resizable(false)
                .exact_height(target_h)
        } else {
            egui::TopBottomPanel::bottom("studio_dock")
                .resizable(true)
                .default_height(self.prefs.bottom_dock_height)
                .min_height(190.0)
        };
        panel
            .frame(egui::Frame::none().fill(pal.surface).stroke(Stroke::new(1.0, pal.border_strong)))
            .show(ctx, |ui| {
                // Minimal separate stereo L/R Master Output Bar pinned on the lower right
                egui::SidePanel::right("master_output_bar")
                    .exact_width(42.0)
                    .resizable(false)
                    .frame(
                        egui::Frame::none()
                            .fill(pal.surface)
                            .stroke(Stroke::new(1.0, pal.border))
                            .inner_margin(egui::Margin::symmetric(8.0, 12.0)),
                    )
                    .show_inside(ui, |ui| {
                        ui.vertical_centered(|ui| {
                            let meter_h = (ui.available_height() - 18.0).max(80.0);
                            ui.horizontal(|ui| {
                                ui.spacing_mut().item_spacing.x = 6.0;
                                Self::draw_meter(ui, peak_l, Vec2::new(8.0, meter_h), true, pal);
                                Self::draw_meter(ui, peak_r, Vec2::new(8.0, meter_h), true, pal);
                            });
                            ui.add_space(4.0);
                            ui.label(
                                RichText::new("L R")
                                    .monospace()
                                    .size(9.0)
                                    .color(pal.text_muted),
                            );
                        });
                    });

                // Tab bar for main dock
                egui::Frame::none()
                    .fill(pal.elevated)
                    .stroke(Stroke::new(1.0, pal.border))
                    .inner_margin(egui::Margin::symmetric(10.0, 5.0))
                    .show(ui, |ui| {
                        ui.horizontal(|ui| {
                            ui.selectable_value(&mut self.dock_tab, DockTab::Editor, "Piano Roll / Sequencer");
                            ui.selectable_value(&mut self.dock_tab, DockTab::Instrument, "Instrument");
                            ui.selectable_value(&mut self.dock_tab, DockTab::Effects, "Effects");
                            ui.selectable_value(&mut self.dock_tab, DockTab::Mixer, "Mixer");
                            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                if ui.small_button("Hide").clicked() {
                                    self.prefs.show_bottom_dock = false;
                                }
                            });
                        });
                    });

                ui.add_space(6.0);
                match self.dock_tab {
                    DockTab::Editor => self.render_editor_tab(ui, pal),
                    DockTab::Instrument => self.render_instrument_tab(ui, pal),
                    DockTab::Effects => self.render_effects_tab(ui, pal),
                    DockTab::Mixer => self.render_mixer_tab(ui, pal, peaks, send_rev_peak, send_dly_peak, peak_l, peak_r),
                }
            });
    }

    fn render_editor_tab(&mut self, ui: &mut egui::Ui, pal: Palette) {
        let Some(tid) = self.selected_track_id else {
            ui.centered_and_justified(|ui| ui.label("Select a track to edit."));
            return;
        };
        let Some(cid) = self.selected_clip_id else {
            ui.centered_and_justified(|ui| ui.label("Select or double-click a clip in the timeline."));
            return;
        };

        let mut next_note_id = self.next_id;
        let audio = &self.audio;

        if let Some(tr) = self.project.tracks.iter_mut().find(|t| t.id == tid) {
            if let Some(clip) = tr.clips.iter_mut().find(|c| c.id == cid) {
                let col = Self::rgb(tr.color);
                if clip.clip_type == TrackType::Drum {
                    ScrollArea::both().show(ui, |ui| {
                        let steps = ((clip.duration_beats * 4.0) as usize).clamp(16, 64);
                        for lane in &DRUM_LANES {
                            ui.horizontal(|ui| {
                                if ui.add_sized(Vec2::new(92.0, 22.0), egui::Button::new(lane.name)).clicked() {
                                    audio.note_on(tr.id, tr.instrument.clone(), lane.pitch, 0.85);
                                }
                                for s in 0..steps {
                                    let beat = s as f32 * 0.25;
                                    let found_idx = clip
                                        .notes
                                        .iter()
                                        .position(|n| n.pitch == lane.pitch && (n.start_beat - beat).abs() < 0.08);
                                    let fill = if found_idx.is_some() {
                                        col
                                    } else if (s / 4) % 2 == 1 {
                                        pal.elevated
                                    } else {
                                        pal.sunken
                                    };
                                    let btn = egui::Button::new("").fill(fill).min_size(Vec2::new(22.0, 22.0));
                                    if ui.add(btn).clicked() {
                                        if let Some(idx) = found_idx {
                                            clip.notes.remove(idx);
                                        } else {
                                            next_note_id += 1;
                                            audio.note_on(tr.id, tr.instrument.clone(), lane.pitch, 0.85);
                                            clip.notes.push(MidiNote {
                                                id: next_note_id,
                                                pitch: lane.pitch,
                                                start_beat: beat,
                                                duration_beats: 0.25,
                                                velocity: if s % 4 == 0 { 0.92 } else { 0.72 },
                                            });
                                        }
                                    }
                                }
                            });
                        }
                    });
                } else if clip.clip_type == TrackType::Midi {
                    ui.horizontal(|ui| {
                        ui.label(RichText::new(&clip.name).strong());
                        if ui.button("Quantize 1/16").clicked() {
                            for n in &mut clip.notes {
                                n.start_beat = (n.start_beat * 4.0).round() / 4.0;
                            }
                        }
                        if ui.button("Clear").clicked() {
                            clip.notes.clear();
                        }
                        ui.label(RichText::new("Click grid to add or remove notes").size(11.0).color(pal.text_muted));
                    });
                    ScrollArea::both().show(ui, |ui| {
                        let rows = 24_u8;
                        let top_pitch = 79_u8; // G5 down to G3
                        let beat_w = 56.0_f32;
                        let row_h = 16.0_f32;
                        let grid_w = (clip.duration_beats * beat_w).max(520.0);
                        let grid_h = rows as f32 * row_h;

                        let (rect, resp) = ui.allocate_exact_size(Vec2::new(48.0 + grid_w, grid_h), Sense::click());
                        let p = ui.painter();

                        for r in 0..rows {
                            let pitch = top_pitch - r;
                            let y = rect.top() + r as f32 * row_h;
                            let black = is_black_key(pitch);
                            p.rect_filled(
                                Rect::from_min_size(Pos2::new(rect.left(), y), Vec2::new(46.0, row_h - 1.0)),
                                Rounding::ZERO,
                                if black { Color32::from_rgb(24, 27, 34) } else { Color32::from_rgb(220, 224, 232) },
                            );
                            p.text(
                                Pos2::new(rect.left() + 42.0, y + row_h * 0.5),
                                egui::Align2::RIGHT_CENTER,
                                midi_to_name(pitch),
                                egui::FontId::monospace(9.0),
                                if black { Color32::WHITE } else { Color32::BLACK },
                            );
                            p.rect_filled(
                                Rect::from_min_size(Pos2::new(rect.left() + 48.0, y), Vec2::new(grid_w, row_h)),
                                Rounding::ZERO,
                                if black { pal.sunken } else { pal.surface },
                            );
                            p.line_segment(
                                [Pos2::new(rect.left() + 48.0, y + row_h), Pos2::new(rect.right(), y + row_h)],
                                Stroke::new(1.0, pal.border),
                            );
                        }

                        // Render notes
                        for n in &clip.notes {
                            if n.pitch > top_pitch || n.pitch <= top_pitch - rows {
                                continue;
                            }
                            let r = top_pitch - n.pitch;
                            let nx = rect.left() + 48.0 + n.start_beat * beat_w;
                            let nw = (n.duration_beats * beat_w).max(8.0);
                            let ny = rect.top() + r as f32 * row_h + 1.0;
                            p.rect_filled(
                                Rect::from_min_size(Pos2::new(nx, ny), Vec2::new(nw - 1.0, row_h - 2.0)),
                                Rounding::same(2.0),
                                col,
                            );
                        }

                        if resp.clicked() {
                            if let Some(pos) = resp.interact_pointer_pos() {
                                let row = ((pos.y - rect.top()) / row_h).floor().clamp(0.0, (rows - 1) as f32) as u8;
                                let pitch = top_pitch - row;
                                if pos.x < rect.left() + 48.0 {
                                    audio.note_on(tr.id, tr.instrument.clone(), pitch, 0.8);
                                } else {
                                    let beat = ((pos.x - (rect.left() + 48.0)) / beat_w * 4.0).floor() / 4.0;
                                    if let Some(idx) = clip.notes.iter().position(|n| {
                                        n.pitch == pitch && beat >= n.start_beat && beat < n.start_beat + n.duration_beats
                                    }) {
                                        clip.notes.remove(idx);
                                    } else {
                                        next_note_id += 1;
                                        audio.note_on(tr.id, tr.instrument.clone(), pitch, 0.78);
                                        clip.notes.push(MidiNote {
                                            id: next_note_id,
                                            pitch,
                                            start_beat: beat,
                                            duration_beats: 0.5,
                                            velocity: 0.78,
                                        });
                                    }
                                }
                            }
                        }
                    });
                } else {
                    ui.horizontal(|ui| {
                        ui.label(RichText::new(&clip.name).strong());
                        ui.add(egui::Slider::new(&mut clip.gain, 0.0..=2.0).text("Clip Gain"));
                    });
                }
            }
        }
        self.next_id = next_note_id;
    }

    fn render_instrument_tab(&mut self, ui: &mut egui::Ui, pal: Palette) {
        let Some(tid) = self.selected_track_id else {
            ui.label("Select an instrument track.");
            return;
        };
        let audio = &self.audio;
        if let Some(tr) = self.project.tracks.iter_mut().find(|t| t.id == tid) {
            if tr.track_type == TrackType::Audio {
                ui.label("Audio track selected. Open Effects to shape its tone.");
                return;
            }
            ui.horizontal(|ui| {
                egui::ComboBox::from_id_salt("inst_kind")
                    .selected_text(tr.instrument.kind.label())
                    .show_ui(ui, |ui| {
                        for k in InstrumentKind::ALL {
                            if ui.selectable_value(&mut tr.instrument.kind, k, k.label()).clicked() {
                                tr.instrument = InstrumentParams::default_for(k);
                                tr.track_type = if k == InstrumentKind::DrumKit {
                                    TrackType::Drum
                                } else {
                                    TrackType::Midi
                                };
                            }
                        }
                    });
                if tr.instrument.kind != InstrumentKind::DrumKit {
                    for w in Waveform::ALL {
                        ui.selectable_value(&mut tr.instrument.waveform, w, w.label());
                    }
                }
            });
            ui.add_space(6.0);
            ui.columns(2, |cols| {
                cols[0].add(egui::Slider::new(&mut tr.instrument.attack, 0.002..=1.2).text("Attack"));
                cols[0].add(egui::Slider::new(&mut tr.instrument.decay, 0.02..=1.5).text("Decay"));
                cols[0].add(egui::Slider::new(&mut tr.instrument.sustain, 0.0..=1.0).text("Sustain"));
                cols[0].add(egui::Slider::new(&mut tr.instrument.release, 0.02..=2.4).text("Release"));
                cols[1].add(egui::Slider::new(&mut tr.instrument.cutoff, 180.0..=10000.0).text("Cutoff Hz"));
                cols[1].add(egui::Slider::new(&mut tr.instrument.resonance, 0.5..=10.0).text("Resonance"));
                cols[1].add(egui::Slider::new(&mut tr.instrument.detune, 0.0..=30.0).text("Detune"));
                cols[1].add(egui::Slider::new(&mut tr.instrument.tone, 0.0..=1.0).text("Tone / Sub"));
            });
            ui.add_space(8.0);
            ui.horizontal(|ui| {
                if tr.instrument.kind == InstrumentKind::DrumKit {
                    for lane in &DRUM_LANES {
                        if ui.add_sized(Vec2::new(72.0, 44.0), egui::Button::new(lane.name)).clicked() {
                            audio.note_on(tr.id, tr.instrument.clone(), lane.pitch, 0.85);
                        }
                    }
                } else {
                    if ui.small_button("Oct -").clicked() {
                        self.octave = (self.octave - 1).max(1);
                    }
                    ui.label(format!("C{}", self.octave));
                    if ui.small_button("Oct +").clicked() {
                        self.octave = (self.octave + 1).min(6);
                    }
                    let base = (self.octave + 1) * 12;
                    for i in 0..=16 {
                        let p = (base + i) as u8;
                        let is_b = is_black_key(p);
                        let btn = egui::Button::new(
                            RichText::new(midi_to_name(p))
                                .size(9.0)
                                .color(if is_b { Color32::WHITE } else { Color32::BLACK }),
                        )
                        .fill(if is_b { Color32::from_rgb(28, 32, 40) } else { Color32::from_rgb(228, 232, 238) })
                        .min_size(Vec2::new(34.0, 46.0));
                        let r = ui.add(btn);
                        if r.clicked() {
                            audio.note_on(tr.id, tr.instrument.clone(), p, 0.82);
                        }
                    }
                }
            });
            let _ = pal;
        }
    }

    fn render_effects_tab(&mut self, ui: &mut egui::Ui, pal: Palette) {
        ui.horizontal(|ui| {
            ui.selectable_value(&mut self.fx_master, false, "Selected Track");
            ui.selectable_value(&mut self.fx_master, true, "Master Bus");
        });
        ui.add_space(6.0);
        if self.fx_master {
            let m = &mut self.project.master;
            ui.columns(3, |cols| {
                cols[0].checkbox(&mut m.eq.enabled, "Master EQ");
                cols[0].add(egui::Slider::new(&mut m.eq.low_db, -12.0..=12.0).text("Low dB"));
                cols[0].add(egui::Slider::new(&mut m.eq.mid_db, -12.0..=12.0).text("Mid dB"));
                cols[0].add(egui::Slider::new(&mut m.eq.high_db, -12.0..=12.0).text("High dB"));
                cols[1].checkbox(&mut m.compressor.enabled, "Limiter / Glue");
                cols[1].add(egui::Slider::new(&mut m.compressor.threshold_db, -36.0..=0.0).text("Thresh dB"));
                cols[1].add(egui::Slider::new(&mut m.compressor.ratio, 1.0..=12.0).text("Ratio"));
                cols[2].checkbox(&mut m.reverb.enabled, "Bus Reverb");
                cols[2].add(egui::Slider::new(&mut m.reverb.mix, 0.0..=0.6).text("Mix"));
            });
            return;
        }

        if let Some(tid) = self.selected_track_id {
            if let Some(tr) = self.project.tracks.iter_mut().find(|t| t.id == tid) {
                let fx = &mut tr.effects;
                ui.columns(5, |cols| {
                    cols[0].checkbox(&mut fx.eq.enabled, "3-Band EQ");
                    cols[0].add(egui::Slider::new(&mut fx.eq.low_db, -12.0..=12.0).text("Low"));
                    cols[0].add(egui::Slider::new(&mut fx.eq.mid_db, -12.0..=12.0).text("Mid"));
                    cols[0].add(egui::Slider::new(&mut fx.eq.high_db, -12.0..=12.0).text("High"));

                    cols[1].checkbox(&mut fx.drive.enabled, "Drive");
                    cols[1].add(egui::Slider::new(&mut fx.drive.amount, 0.0..=1.0).text("Warmth"));

                    cols[2].checkbox(&mut fx.compressor.enabled, "Compressor");
                    cols[2].add(egui::Slider::new(&mut fx.compressor.threshold_db, -48.0..=0.0).text("Thresh"));
                    cols[2].add(egui::Slider::new(&mut fx.compressor.ratio, 1.0..=12.0).text("Ratio"));
                    cols[2].add(egui::Slider::new(&mut fx.compressor.makeup_db, 0.0..=12.0).text("Gain"));

                    cols[3].checkbox(&mut fx.delay.enabled, "Echo Delay");
                    cols[3].add(egui::Slider::new(&mut fx.delay.time_sec, 0.05..=1.0).text("Time s"));
                    cols[3].add(egui::Slider::new(&mut fx.delay.feedback, 0.0..=0.82).text("Feedbk"));
                    cols[3].add(egui::Slider::new(&mut fx.delay.mix, 0.0..=0.9).text("Mix"));

                    cols[4].checkbox(&mut fx.reverb.enabled, "Room Reverb");
                    cols[4].add(egui::Slider::new(&mut fx.reverb.decay, 0.5..=4.0).text("Decay s"));
                    cols[4].add(egui::Slider::new(&mut fx.reverb.mix, 0.0..=0.9).text("Mix"));
                });
            }
        }
        let _ = pal;
    }

    fn render_mixer_tab(
        &mut self,
        ui: &mut egui::Ui,
        pal: Palette,
        peaks: &std::collections::HashMap<u64, f32>,
        send_rev_peak: f32,
        send_dly_peak: f32,
        peak_l: f32,
        peak_r: f32,
    ) {
        // Dedicated separate Master Out control panel pinned far right
        egui::SidePanel::right("mixer_master_control")
            .exact_width(114.0)
            .resizable(false)
            .frame(
                egui::Frame::none()
                    .fill(pal.sunken)
                    .stroke(Stroke::new(1.0, pal.border_strong))
                    .inner_margin(8.0),
            )
            .show_inside(ui, |ui| {
                egui::Frame::none()
                    .fill(pal.elevated)
                    .stroke(Stroke::new(1.0, pal.border_strong))
                    .rounding(Rounding::same(5.0))
                    .inner_margin(8.0)
                    .show(ui, |ui| {
                        ui.vertical_centered(|ui| {
                            ui.label(
                                RichText::new("MASTER")
                                    .strong()
                                    .size(10.0)
                                    .color(pal.accent),
                            );
                            if ui.small_button("FX").clicked() {
                                self.fx_master = true;
                                self.dock_tab = DockTab::Effects;
                            }
                            ui.add_space(4.0);
                            Self::draw_meter_fader(
                                ui,
                                "master_mf",
                                &mut self.project.master.volume,
                                1.0,
                                peak_l,
                                peak_r,
                                true,
                                92.0,
                                pal.accent,
                                pal,
                            );
                        });
                    });
            });

        // Dedicated Reverb & Delay Send Return strips alongside Master Out
        egui::SidePanel::right("mixer_send_returns")
            .exact_width(196.0)
            .resizable(false)
            .frame(
                egui::Frame::none()
                    .fill(pal.sunken)
                    .stroke(Stroke::new(1.0, pal.border_strong))
                    .inner_margin(8.0),
            )
            .show_inside(ui, |ui| {
                ui.horizontal_top(|ui| {
                    // Reverb Return
                    egui::Frame::none()
                        .fill(pal.surface)
                        .stroke(Stroke::new(1.0, pal.border))
                        .rounding(Rounding::same(5.0))
                        .inner_margin(6.0)
                        .show(ui, |ui| {
                            ui.set_width(78.0);
                            ui.vertical_centered(|ui| {
                                let rev = &mut self.project.sends.reverb;
                                ui.label(RichText::new("REVERB").strong().size(9.5).color(Color32::from_rgb(139, 123, 232)));
                                let rev_label = if rev.enabled { "ON" } else { "OFF" };
                                ui.toggle_value(&mut rev.enabled, rev_label);
                                ui.add(egui::Slider::new(&mut rev.decay, 0.6..=4.0).text("Dec").show_value(false));
                                let rv = if rev.enabled { send_rev_peak } else { 0.0 };
                                Self::draw_meter_fader(
                                    ui,
                                    "rev_mf",
                                    &mut rev.level,
                                    0.72,
                                    rv,
                                    rv * 0.96,
                                    true,
                                    68.0,
                                    Color32::from_rgb(139, 123, 232),
                                    pal,
                                );
                            });
                        });
                    // Delay Return
                    egui::Frame::none()
                        .fill(pal.surface)
                        .stroke(Stroke::new(1.0, pal.border))
                        .rounding(Rounding::same(5.0))
                        .inner_margin(6.0)
                        .show(ui, |ui| {
                            ui.set_width(78.0);
                            ui.vertical_centered(|ui| {
                                let dly = &mut self.project.sends.delay;
                                ui.label(RichText::new("DELAY").strong().size(9.5).color(Color32::from_rgb(50, 168, 194)));
                                let dly_label = if dly.enabled { "ON" } else { "OFF" };
                                ui.toggle_value(&mut dly.enabled, dly_label);
                                ui.add(egui::Slider::new(&mut dly.time_sec, 0.08..=0.9).text("T").show_value(false));
                                ui.add(egui::Slider::new(&mut dly.feedback, 0.0..=0.82).text("F").show_value(false));
                                let dv = if dly.enabled { send_dly_peak } else { 0.0 };
                                Self::draw_meter_fader(
                                    ui,
                                    "dly_mf",
                                    &mut dly.level,
                                    0.65,
                                    dv,
                                    dv,
                                    false,
                                    58.0,
                                    Color32::from_rgb(50, 168, 194),
                                    pal,
                                );
                            });
                        });
                });
            });

        // Scrollable track strips live separately from Sends and Master Out
        ScrollArea::horizontal().id_salt("mixer_tracks_scroll").show(ui, |ui| {
            ui.horizontal_top(|ui| {
                for tr in &mut self.project.tracks {
                    let is_sel = self.selected_track_id == Some(tr.id);
                    let is_stereo = tr.track_type != TrackType::Audio;
                    let tr_color = Self::rgb(tr.color);
                    egui::Frame::none()
                        .fill(if is_sel { pal.elevated } else { pal.surface })
                        .stroke(Stroke::new(1.0, if is_sel { pal.border_strong } else { pal.border }))
                        .rounding(Rounding::same(5.0))
                        .inner_margin(8.0)
                        .show(ui, |ui| {
                            ui.set_width(98.0);
                            ui.vertical_centered(|ui| {
                                ui.label(RichText::new(&tr.name).strong().size(11.0).color(tr_color));
                                ui.add(egui::Slider::new(&mut tr.pan, -1.0..=1.0).text("Pan"));
                                ui.horizontal(|ui| {
                                    ui.toggle_value(&mut tr.sends.reverb.enabled, "R");
                                    ui.add(egui::Slider::new(&mut tr.sends.reverb.amount, 0.0..=1.0).show_value(false));
                                });
                                ui.horizontal(|ui| {
                                    ui.toggle_value(&mut tr.sends.delay.enabled, "D");
                                    ui.add(egui::Slider::new(&mut tr.sends.delay.amount, 0.0..=1.0).show_value(false));
                                });
                                let lv = if tr.muted { 0.0 } else { peaks.get(&tr.id).copied().unwrap_or(0.0) };
                                let pan = (tr.pan + 1.0) * 0.5;
                                let lv_l = if is_stereo { lv * (1.0 - pan).sqrt() * 1.15 } else { lv };
                                let lv_r = if is_stereo { lv * pan.sqrt() * 1.15 } else { lv };
                                Self::draw_meter_fader(
                                    ui,
                                    ("trk_mf", tr.id),
                                    &mut tr.volume,
                                    1.0,
                                    lv_l,
                                    lv_r,
                                    is_stereo,
                                    68.0,
                                    tr_color,
                                    pal,
                                );
                                ui.horizontal(|ui| {
                                    ui.toggle_value(&mut tr.muted, "M");
                                    ui.toggle_value(&mut tr.solo, "S");
                                });
                            });
                        });
                }
            });
        });
    }

    fn render_modals(&mut self, ctx: &egui::Context) {
        if self.show_customize {
            let mut open = self.show_customize;
            egui::Window::new("Customize Interface")
                .open(&mut open)
                .collapsible(false)
                .show(ctx, |ui| {
                    ui.label("Theme");
                    ui.horizontal(|ui| {
                        ui.selectable_value(&mut self.prefs.theme, ThemeId::Graphite, "Graphite");
                        ui.selectable_value(&mut self.prefs.theme, ThemeId::StudioLight, "Studio Light");
                        ui.selectable_value(&mut self.prefs.theme, ThemeId::WarmAnalog, "Warm Analog");
                        ui.selectable_value(&mut self.prefs.theme, ThemeId::NordicSlate, "Nordic Slate");
                    });
                    ui.separator();
                    ui.label("Accent Color");
                    ui.horizontal(|ui| {
                        ui.selectable_value(&mut self.prefs.accent, AccentId::Cyan, "Cyan");
                        ui.selectable_value(&mut self.prefs.accent, AccentId::Amber, "Amber");
                        ui.selectable_value(&mut self.prefs.accent, AccentId::Emerald, "Emerald");
                        ui.selectable_value(&mut self.prefs.accent, AccentId::Coral, "Coral");
                        ui.selectable_value(&mut self.prefs.accent, AccentId::Violet, "Violet");
                    });
                    ui.separator();
                    ui.label("Track Density");
                    ui.horizontal(|ui| {
                        ui.selectable_value(&mut self.prefs.density, DensityId::Compact, "Compact");
                        ui.selectable_value(&mut self.prefs.density, DensityId::Standard, "Standard");
                        ui.selectable_value(&mut self.prefs.density, DensityId::Spacious, "Spacious");
                    });
                });
            self.show_customize = open;
        }

        if self.show_export {
            let mut open = self.show_export;
            egui::Window::new("Export Stereo WAV")
                .open(&mut open)
                .collapsible(false)
                .show(ctx, |ui| {
                    ui.checkbox(&mut self.export_loop_only, "Export loop region only");
                    ui.horizontal(|ui| {
                        ui.label("Output file:");
                        ui.text_edit_singleline(&mut self.export_path);
                    });
                    if ui.button("Render WAV (44.1 kHz, 16-bit)").clicked() {
                        let start = if self.export_loop_only { self.project.loop_start_beat } else { 0.0 };
                        let end = if self.export_loop_only {
                            self.project.loop_end_beat
                        } else {
                            self.project
                                .tracks
                                .iter()
                                .flat_map(|t| t.clips.iter().map(|c| c.start_beat + c.duration_beats))
                                .fold(16.0_f32, f32::max)
                        };
                        match export_project_to_wav(&self.project, start, end, Path::new(&self.export_path)) {
                            Ok(frames) => {
                                let msg = format!("Exported {frames} frames to {}", self.export_path);
                                self.toast(ctx, msg);
                            }
                            Err(e) => {
                                let msg = format!("Export failed: {e}");
                                self.toast(ctx, msg);
                            }
                        }
                    }
                });
            self.show_export = open;
        }

        if self.show_project {
            let mut open = self.show_project;
            egui::Window::new("Project Session")
                .open(&mut open)
                .collapsible(false)
                .show(ctx, |ui| {
                    ui.horizontal(|ui| {
                        ui.label("Project JSON:");
                        ui.text_edit_singleline(&mut self.project_path);
                    });
                    ui.horizontal(|ui| {
                        if ui.button("Save JSON").clicked() {
                            if let Ok(json) = serde_json::to_string_pretty(&self.project) {
                                let path = self.project_path.clone();
                                match std::fs::write(&path, json) {
                                    Ok(()) => self.toast(ctx, format!("Saved {path}")),
                                    Err(e) => self.toast(ctx, format!("Save error: {e}")),
                                }
                            }
                        }
                        if ui.button("Load JSON").clicked() {
                            let path = self.project_path.clone();
                            match std::fs::read_to_string(&path)
                                .map_err(|e| e.to_string())
                                .and_then(|s| serde_json::from_str::<Project>(&s).map_err(|e| e.to_string()))
                            {
                                Ok(proj) => {
                                    self.audio.stop();
                                    self.project = proj;
                                    self.selected_track_id = self.project.tracks.first().map(|t| t.id);
                                    self.selected_clip_id = None;
                                    self.toast(ctx, format!("Loaded {path}"));
                                }
                                Err(e) => self.toast(ctx, format!("Load error: {e}")),
                            }
                        }
                    });
                    ui.separator();
                    ui.horizontal(|ui| {
                        ui.label("Import WAV:");
                        ui.text_edit_singleline(&mut self.wav_import_path);
                        if ui.button("Import").clicked() {
                            match load_wav_file(Path::new(&self.wav_import_path)) {
                                Ok((samples, sr)) => {
                                    let dur_sec = samples.len() as f32 / sr.max(1) as f32;
                                    let dur_beats = (dur_sec * self.project.bpm / 60.0).max(1.0);
                                    let peaks = compute_peaks(&samples, 220);
                                    let cid = self.uid();
                                    let import_name = self.wav_import_path.clone();
                                    let start_beat = self.audio.meter_snapshot().playhead_beat;
                                    let mut imported = false;
                                    if let Some(tr) = self.project.tracks.iter_mut().find(|t| t.track_type == TrackType::Audio) {
                                        tr.clips.push(TimelineClip {
                                            id: cid,
                                            name: import_name,
                                            clip_type: TrackType::Audio,
                                            start_beat,
                                            duration_beats: dur_beats,
                                            notes: Vec::new(),
                                            audio_samples: samples,
                                            audio_sample_rate: sr,
                                            peaks,
                                            gain: 1.0,
                                        });
                                        imported = true;
                                    }
                                    if imported {
                                        self.selected_clip_id = Some(cid);
                                        self.toast(ctx, "Imported WAV clip.");
                                    } else {
                                        self.toast(ctx, "Add an Audio track first.");
                                    }
                                }
                                Err(e) => self.toast(ctx, format!("WAV import failed: {e}")),
                            }
                        }
                    });
                    ui.separator();
                    ui.horizontal(|ui| {
                        if ui.button("New Blank").clicked() {
                            self.audio.stop();
                            self.project = create_blank_project();
                            self.selected_track_id = self.project.tracks.first().map(|t| t.id);
                            self.selected_clip_id = None;
                        }
                        if ui.button("Load Starter Demo").clicked() {
                            self.audio.stop();
                            self.project = create_starter_project();
                            self.selected_track_id = self.project.tracks.first().map(|t| t.id);
                            self.selected_clip_id = self.project.tracks.first().and_then(|t| t.clips.first().map(|c| c.id));
                        }
                    });
                });
            self.show_project = open;
        }
    }
}

impl eframe::App for HexaApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        let pal = apply_theme(ctx, self.prefs.theme, self.prefs.accent);
        self.handle_shortcuts(ctx);
        self.audio.sync_project(&self.project, self.prefs.metronome_enabled);

        let meter = self.audio.meter_snapshot();
        if meter.is_playing || meter.is_recording || meter.master_peak > 0.005 {
            ctx.request_repaint();
        }

        self.render_transport(
            ctx,
            pal,
            meter.playhead_beat,
            meter.is_playing,
            meter.is_recording,
            meter.master_peak,
        );
        self.render_bottom_dock(
            ctx,
            pal,
            &meter.track_peaks,
            meter.send_reverb_peak,
            meter.send_delay_peak,
            meter.master_peak_l,
            meter.master_peak_r,
        );
        self.render_timeline(ctx, pal, meter.playhead_beat, &meter.track_peaks, meter.input_level);
        self.render_modals(ctx);

        // OS File Drag-and-Drop Preview Overlay
        let hovered_files = ctx.input(|i| i.raw.hovered_files.clone());
        if !hovered_files.is_empty() {
            let hovered_ext = hovered_files
                .first()
                .and_then(|f| f.path.as_ref())
                .and_then(|p| p.extension())
                .and_then(|s| s.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            let sel_type = self
                .selected_track_id
                .and_then(|tid| self.project.tracks.iter().find(|t| t.id == tid))
                .map(|t| t.track_type);

            let (label, valid) = match hovered_ext.as_str() {
                "mid" | "midi" => match sel_type {
                    Some(TrackType::Midi) => ("Drop MIDI (.mid) onto selected MIDI track", true),
                    Some(_) => ("MIDI files can only drop on a selected MIDI track", false),
                    None => ("Drop MIDI (.mid) to create a new MIDI track", true),
                },
                "wav" => match sel_type {
                    Some(TrackType::Audio) => ("Drop audio (.wav) onto selected Audio track", true),
                    Some(_) => ("Audio files can only drop on an Audio track", false),
                    None => ("Drop audio (.wav) to create a new Audio track", true),
                },
                _ => match sel_type {
                    None => ("Drop .wav audio or .mid MIDI file to create a new track", true),
                    Some(_) => ("Drop .wav onto Audio track or .mid onto selected MIDI track", true),
                },
            };

            egui::Area::new(egui::Id::new("file_drop_preview"))
                .anchor(egui::Align2::CENTER_TOP, Vec2::new(0.0, 56.0))
                .show(ctx, |ui| {
                    let stroke_col = if valid { pal.accent } else { Color32::from_rgb(239, 75, 83) };
                    egui::Frame::none()
                        .fill(pal.elevated)
                        .stroke(Stroke::new(1.5, stroke_col))
                        .rounding(Rounding::same(6.0))
                        .inner_margin(egui::Margin::symmetric(14.0, 8.0))
                        .show(ui, |ui| {
                            ui.label(RichText::new(label).size(12.0).strong().color(pal.text));
                        });
                });
        }

        // OS File Drop Import (.wav Audio and .mid/.midi MIDI files)
        let dropped_files = ctx.input(|i| i.raw.dropped_files.clone());
        for file in dropped_files {
            let Some(path) = file.path else {
                continue;
            };
            let ext = path
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let clip_name = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Imported Clip")
                .to_string();

            if ext == "wav" {
                match load_wav_file(&path) {
                    Ok((samples, sr)) => {
                        let dur_sec = samples.len() as f32 / sr.max(1) as f32;
                        let dur_beats = (dur_sec * self.project.bpm / 60.0).max(1.0);
                        let peaks = compute_peaks(&samples, 220);
                        let cid = self.uid();
                        let start_beat = meter.playhead_beat.max(0.0);
                        let new_clip = TimelineClip {
                            id: cid,
                            name: clip_name.clone(),
                            clip_type: TrackType::Audio,
                            start_beat,
                            duration_beats: dur_beats,
                            notes: Vec::new(),
                            audio_samples: samples,
                            audio_sample_rate: sr,
                            peaks,
                            gain: 1.0,
                        };
                        match self.selected_track_id {
                            Some(tid) => {
                                let mut imported_ok = false;
                                if let Some(tr) = self.project.tracks.iter_mut().find(|t| t.id == tid) {
                                    if tr.track_type == TrackType::Audio {
                                        tr.clips.push(new_clip);
                                        imported_ok = true;
                                    }
                                }
                                if imported_ok {
                                    self.selected_clip_id = Some(cid);
                                    self.toast(ctx, format!("Imported {clip_name}"));
                                } else {
                                    self.toast(ctx, "Audio files can only be dropped on an Audio track.");
                                }
                            }
                            None => {
                                let new_tid = self.uid();
                                let color = TRACK_COLORS[self.project.tracks.len() % TRACK_COLORS.len()];
                                self.project.tracks.push(Track {
                                    id: new_tid,
                                    name: clip_name.clone(),
                                    track_type: TrackType::Audio,
                                    color,
                                    volume: 0.85,
                                    pan: 0.0,
                                    muted: false,
                                    solo: false,
                                    armed: false,
                                    instrument: InstrumentParams::default_for(InstrumentKind::PolySynth),
                                    effects: TrackEffects::default(),
                                    sends: Default::default(),
                                    automation: Vec::new(),
                                    clips: vec![new_clip],
                                });
                                self.selected_track_id = Some(new_tid);
                                self.selected_clip_id = Some(cid);
                                self.toast(ctx, format!("Created audio track \"{clip_name}\""));
                            }
                        }
                    }
                    Err(e) => self.toast(ctx, format!("WAV import failed: {e}")),
                }
            } else if ext == "mid" || ext == "midi" {
                let mut next_note_id = self.next_id;
                let parsed_res = parse_midi_file(&path, &mut next_note_id);
                self.next_id = next_note_id;
                match parsed_res {
                    Ok(parsed) if !parsed.notes.is_empty() => {
                        let bpb = self.project.beats_per_bar.max(1) as f32;
                        let dur_beats = bpb.max((parsed.duration_beats / bpb).ceil() * bpb);
                        let cid = self.uid();
                        let start_beat = meter.playhead_beat.max(0.0);
                        let note_count = parsed.notes.len();
                        let new_clip = TimelineClip {
                            id: cid,
                            name: parsed.name.clone(),
                            clip_type: TrackType::Midi,
                            start_beat,
                            duration_beats: dur_beats,
                            notes: parsed.notes,
                            audio_samples: Vec::new(),
                            audio_sample_rate: 44100,
                            peaks: Vec::new(),
                            gain: 1.0,
                        };
                        match self.selected_track_id {
                            Some(tid) => {
                                let mut imported_ok = false;
                                if let Some(tr) = self.project.tracks.iter_mut().find(|t| t.id == tid) {
                                    if tr.track_type == TrackType::Midi {
                                        tr.clips.push(new_clip);
                                        imported_ok = true;
                                    }
                                }
                                if imported_ok {
                                    self.selected_clip_id = Some(cid);
                                    self.dock_tab = DockTab::Editor;
                                    self.toast(ctx, format!("Imported MIDI \"{}\" ({note_count} notes)", parsed.name));
                                } else {
                                    self.toast(ctx, "MIDI files can only be dropped on a selected MIDI track.");
                                }
                            }
                            None => {
                                let new_tid = self.uid();
                                let color = TRACK_COLORS[self.project.tracks.len() % TRACK_COLORS.len()];
                                self.project.tracks.push(Track {
                                    id: new_tid,
                                    name: parsed.name.clone(),
                                    track_type: TrackType::Midi,
                                    color,
                                    volume: 0.80,
                                    pan: 0.0,
                                    muted: false,
                                    solo: false,
                                    armed: false,
                                    instrument: InstrumentParams::default_for(InstrumentKind::PolySynth),
                                    effects: TrackEffects::default(),
                                    sends: Default::default(),
                                    automation: Vec::new(),
                                    clips: vec![new_clip],
                                });
                                self.selected_track_id = Some(new_tid);
                                self.selected_clip_id = Some(cid);
                                self.dock_tab = DockTab::Editor;
                                self.toast(ctx, format!("Created MIDI track \"{}\" ({note_count} notes)", parsed.name));
                            }
                        }
                    }
                    Ok(_) => self.toast(ctx, "No playable notes found in that MIDI file."),
                    Err(e) => self.toast(ctx, format!("MIDI import failed: {e}")),
                }
            } else {
                self.toast(ctx, "Drop a .wav audio or .mid/.midi file.");
            }
        }

        // Toast overlay
        if let Some((msg, until)) = &self.status_toast {
            let now = ctx.input(|i| i.time);
            if *until > 0.0 && now > *until {
                self.status_toast = None;
            } else {
                egui::Area::new(egui::Id::new("toast"))
                    .anchor(egui::Align2::RIGHT_BOTTOM, Vec2::new(-16.0, -16.0))
                    .show(ctx, |ui| {
                        egui::Frame::none()
                            .fill(pal.elevated)
                            .stroke(Stroke::new(1.0, pal.border_strong))
                            .rounding(Rounding::same(5.0))
                            .inner_margin(egui::Margin::symmetric(12.0, 8.0))
                            .show(ui, |ui| {
                                ui.label(RichText::new(msg).size(12.0).color(pal.text));
                            });
                    });
            }
        }
    }
}
