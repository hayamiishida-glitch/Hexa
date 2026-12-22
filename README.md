# Hexa

Hexa is a lightweight, customizable Digital Audio Workstation with multi-track recording, built-in virtual instruments, live audio effects, a piano roll, drum sequencer, mixer console, and offline WAV export.

## Download (Windows)

Pre-built Windows releases are published automatically from GitHub Actions on the **Releases** page:

- **Full Installer** — `Hexa-v<version>-windows-x86_64-setup.exe` (Start Menu & optional Desktop shortcuts, `.hexa.json` file association, uninstaller)
- **Portable Archive** — `Hexa-v<version>-windows-x86_64-portable.zip` (extract and run `hexa.exe`)

To trigger a new release build, push a version tag:

```bash
git tag v0.1.0-alpha.1
git push origin v0.1.0-alpha.1
```

## Features

- **Timeline & Arrangement**: multi-track editing with mute, solo, record arm, live peak meters, loop brackets, adaptive grid snapping (up to 1/128), split/duplicate/move clips, and smooth scrolling.
- **Built-in Instruments**: Poly Synth, Electric Piano, Bass Synth, Warm Pad, and synthesized 8-piece Drum Kit.
- **Studio Effects**: Parametric EQ (up to 8 customizable bands with Big Mode and live spectrum analyzer), Warm Drive, Compressor / Limiter (with live transfer curve and gain-reduction metering), Echo Delay, and detailed Algorithmic Reverb (presets, pre-delay, decay, size, damping, low-cut, early reflections, stereo width, and live tail visualizer).
- **Empty FX Chain by Default**: start clean with zero inserts; drag effects from the browser sidebar or right-click empty space in the Studio Dock to add them.
- **Recording & I/O**: microphone recording, `.wav` and `.mid`/`.midi` import, `.hexa.json` project save/load, and 16-bit 44.1 kHz stereo WAV export.
- **Customizable Workspace**: multiple themes, accent colors, grid line visibility, and keyboard shortcuts (`Ctrl+C`, `Ctrl+P`, `Ctrl+E`, `Ctrl+Z`, `Ctrl+Shift+Z`, `Ctrl+S`).

## Repository Layout

- `hexa-desktop/` — Native Windows/desktop edition written in Rust (`eframe`/`egui`, `cpal`, `hound`)
  - `assets/hexa.ico` — Application icon
  - `installer/hexa.iss` — Inno Setup Windows installer script
- `src/` — Interactive studio frontend (React, TypeScript, Vite, Tailwind CSS, Web Audio API)
- `.github/workflows/hexa-alpha-release.yml` — Automated Windows release build, portable ZIP, and Inno Setup installer workflow

## Building from Source

### Windows Desktop Edition (Rust)

Requires [Rust](https://rustup.rs) 1.78+. For the full installer, also install [Inno Setup 6](https://jrsoftware.org/isinfo.php).

```powershell
# Run in release mode
cargo run --release --manifest-path hexa-desktop/Cargo.toml

# Build standalone executable
cargo build --release --manifest-path hexa-desktop/Cargo.toml

# Build Windows setup installer
"C:\Program Files (x86)\Inno Setup 6\ISCC.exe" /DMyAppVersion=0.1.0-alpha.1 hexa-desktop\installer\hexa.iss
```

## License

Licensed under the [Apache License 2.0](LICENSE).
