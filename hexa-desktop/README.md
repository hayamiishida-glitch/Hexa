# Hexa — Desktop Edition (Windows x64)

A standalone, lightweight, customizable Digital Audio Workstation written in pure Rust using `eframe`/`egui` for the UI, `cpal` for real-time audio I/O, and `hound` for WAV import/export.

## Prerequisites

- **Rust toolchain** (1.78+ recommended): https://rustup.rs
- **Linux only:** ALSA development headers (`sudo apt install libasound2-dev pkg-config` on Debian/Ubuntu)
- **Windows:** MSVC toolchain (included with Visual Studio Build Tools). Optional: [Inno Setup 6](https://jrsoftware.org/isinfo.php) to compile the setup installer.
- **macOS:** No extra system dependencies required.

## Build & Run

Always run in **release** mode for smooth, glitch-free real-time DSP audio:

```bash
cd hexa-desktop
cargo run --release
```

To build a standalone executable:

```bash
cargo build --release --manifest-path hexa-desktop/Cargo.toml
# Output: hexa-desktop/target/release/hexa.exe (Windows) or hexa (Linux/macOS)
```

On Windows, `build.rs` embeds the application icon (`assets/hexa.ico`), UAC `requireAdministrator` manifest (`hexa.exe.manifest`), and Windows `VERSIONINFO` (`hexa.rc`).

## Building the Windows Installer

With Inno Setup 6 installed:

```powershell
cargo build --release --manifest-path hexa-desktop/Cargo.toml
"C:\Program Files (x86)\Inno Setup 6\ISCC.exe" /DMyAppVersion=0.1.0-alpha.1 hexa-desktop\installer\hexa.iss
# Output: dist-installer\Hexa-v0.1.0-alpha.1-windows-x86_64-setup.exe
```

## Included Features

- **Multi-track timeline & clip editor** with track headers (Mute, Solo, Arm, Volume, live peak meter), measure ruler, smooth playhead scrubbing, loop bracket, cross-track clip drag/drop, split at playhead, duplicate, delete, and zoom.
- **5 Built-in virtual instruments** (pure Rust DSP): Poly Synth, Electric Piano, Bass Synth, Warm Pad, and 8-piece synthesized Drum Kit.
- **Per-track & Master Bus effects chain**: Parametric EQ, Soft Drive / Saturation, Compressor / Limiter, Filtered Echo Delay, Algorithmic Room Reverb, plus Reverb/Delay Send Returns.
- **Multi-track microphone recording** via `cpal` input stream + drag-and-drop `.wav` audio & `.mid`/`.midi` MIDI import.
- **Piano Roll & 16-Step Drum Sequencer** with note audition, draw/delete, quantize, and clear.
- **On-screen playable keyboard & drum pads** + QWERTY keyboard playing (`A–K`).
- **Mixer Console** with live stereo meters, vertical dB faders, pan controls, M/S, and Send Returns.
- **Customizable UI**: 4 themes (Graphite, Studio Light, Warm Analog, Nordic Slate), 5 accent colors, and 3 track row densities.
- **Offline Stereo WAV Export** (44.1 kHz, 16-bit PCM) & **Project JSON Save / Load** (`.hexa.json`).

## Project Structure

- `Cargo.toml` — `hexa` crate manifest
- `build.rs` — Embeds `assets/hexa.ico`, `hexa.exe.manifest`, and `hexa.rc` Windows resources
- `assets/hexa.ico` — Multi-resolution application icon
- `installer/hexa.iss` — Inno Setup Windows installer script
- `src/main.rs` — Desktop entry point (`HexaApp`)
- `src/model.rs` — Project, Track, Clip, Instrument, Effect, Key Change, and Starter Demo models
- `src/dsp.rs` — Pure-Rust synthesizers, biquad EQ, drive, compressor, delay, reverb, WAV I/O, and SMF MIDI parser
- `src/audio.rs` — Real-time `cpal` output/input streams, lookahead scheduler, and live metering
- `src/theme.rs` — Multi-theme palette & accent system for `egui`
- `src/ui.rs` — Complete studio interface (`HexaApp`)
