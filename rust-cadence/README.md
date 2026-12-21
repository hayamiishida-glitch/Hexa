# Hexa Alpha — `v0.1.0-alpha.1` (Rust Desktop Edition)

A standalone, lightweight, customizable Digital Audio Workstation written in pure Rust using `eframe`/`egui` for the UI, `cpal` for real-time audio I/O, and `hound` for WAV import/export.

## Prerequisites

- **Rust toolchain** (1.78+ recommended): https://rustup.rs
- **Linux only:** ALSA development headers (`sudo apt install libasound2-dev pkg-config` on Debian/Ubuntu)
- **macOS / Windows:** No extra system dependencies required.

## Build & Run

Always run in **release** mode for smooth, glitch-free real-time DSP audio:

```bash
cd rust-cadence
cargo run --release
```

To build a standalone Alpha executable:

```bash
cargo build --release --manifest-path rust-cadence/Cargo.toml
# Output: rust-cadence/target/release/hexa.exe (Windows) or hexa (Linux/macOS)
```

On Windows, `build.rs` embeds a UAC `requireAdministrator` manifest (`hexa.exe.manifest`) and Windows `VERSIONINFO` (`0.1.0-alpha.1` via `hexa.rc`) so launching `hexa.exe` always requests Administrator privileges.

## GitHub Actions Windows EXE Build

Pushing to GitHub automatically triggers `.github/workflows/hexa-alpha-release.yml`, which validates the web build, runs Rust tests, compiles `hexa.exe` (`0.1.0-alpha.1`) on `windows-latest`, and uploads `Hexa-v0.1.0-alpha.1-windows-x86_64.zip` as a workflow artifact (or attaches it as a GitHub pre-release when pushing a `v*` tag such as `v0.1.0-alpha.1`).

## Included Features (Alpha)

- **Multi-track timeline & clip editor** with track headers (Mute, Solo, Arm, Volume, live peak meter), measure ruler, smooth un-snapped playhead scrubbing, loop bracket, cross-track clip drag/drop, split at playhead, duplicate, delete, and zoom.
- **5 Built-in virtual instruments** (all pure Rust DSP): Poly Synth, Electric Piano, Bass Synth, Warm Pad, and 8-piece synthesized Drum Kit.
- **Per-track & Master Bus effects chain**: 3-Band EQ, Soft Drive / Saturation, Compressor / Limiter, Filtered Echo Delay, Algorithmic Room Reverb, plus Reverb/Delay Send Returns.
- **Multi-track microphone recording** via `cpal` input stream + drag-and-drop `.wav` audio & `.mid`/`.midi` MIDI import (auto-creates tracks when no track is selected).
- **Piano Roll & 16-Step Drum Sequencer** with note audition, draw/delete, quantize, and clear.
- **On-screen playable keyboard & drum pads** + QWERTY keyboard playing (`A–;`).
- **Mixer Console** with live stereo meters, vertical dB faders, pan controls, M/S, and Send Returns.
- **Customizable UI**: 4 themes (Graphite, Studio Light, Warm Analog, Nordic Slate), 5 accent colors, and 3 track row densities.
- **Offline Stereo WAV Export** (44.1 kHz, 16-bit PCM) & **Project JSON Save / Load** (`project.hexa.json`).

## Project Structure

- `Cargo.toml` — `hexa` crate manifest (`0.1.0-alpha.1`)
- `build.rs` — Embeds `hexa.exe.manifest` (`requireAdministrator`) and `hexa.rc` Windows version info
- `hexa.exe.manifest` / `hexa.rc` — Windows UAC manifest and version resource script
- `src/main.rs` — Desktop entry point (`HexaApp`)
- `src/model.rs` — Project, Track, Clip, Instrument, Effect, Key Change, and Starter Demo models
- `src/dsp.rs` — Pure-Rust synthesizers, biquad EQ, drive, compressor, delay, reverb, WAV I/O, and SMF MIDI parser
- `src/audio.rs` — Real-time `cpal` output/input streams, lookahead scheduler, and live metering
- `src/theme.rs` — Multi-theme palette & accent system for `egui`
- `src/ui.rs` — Complete studio interface (`HexaApp`)
