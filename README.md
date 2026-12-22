# Hexa

Hexa is a lightweight, customizable Digital Audio Workstation with multi-track recording, built-in virtual instruments, live audio effects, a piano roll, drum sequencer, mixer console, and offline WAV export.

## Download & Install (Windows)

Hexa ships as a **single standalone all-in-one Windows installer** (`Hexa-v0.1.0-alpha.1-windows-x64-setup.exe`). Everything—app interface, audio engine, bundled fonts, runtime, and icons—is installed directly to your PC (`C:\Program Files\Hexa` by default) with zero internet connection required afterward.

- Installs with a classic setup wizard (License, custom install directory, Start Menu & Desktop shortcuts, `.dawproject` file association, and Add/Remove Programs uninstaller).
- Uninstalling or updating keeps your saved projects intact.

Download from the **Actions** tab (latest **Hexa Windows Release Build** → **Artifacts**) or from the **Releases** page after pushing a `v*` tag:

```bash
git tag v0.1.0-alpha.1
git push origin v0.1.0-alpha.1
```

## Features

- **Timeline & Arrangement**: multi-track editing with mute, solo, record arm, live peak meters, loop brackets, adaptive grid snapping up to 1/128, split/duplicate/move clips, and smooth middle-mouse scrolling.
- **Built-in Instruments**: Poly Synth, Electric Piano, Bass Synth, Warm Pad, and synthesized 8-piece Drum Kit.
- **Studio Effects**:
  - **Parametric EQ** with up to 8 customizable nodes, **Big Mode** (double-click graph), and live FFT spectrum analyzer playback behind the curve.
  - **Warm Drive** harmonic saturation.
  - **Compressor / Limiter** with live knee transfer curve, scrolling gain-reduction history, and dB meter.
  - **Echo Delay** with filtered feedback.
  - **Detailed Reverb** with room presets, pre-delay, decay, size, damping, low-cut, early reflections, stereo width, mix, and live wet-tail visualizer.
- **Empty FX Chain by Default**: starts clean with 0 effects; drag FX from the sidebar or right-click empty space in the Studio Dock to insert them.
- **Recording & I/O**: microphone recording, audio input/output hardware & bus selection, `.wav` / `.mid` / `.dawproject` import, `.hexa.json` / `.dawproject` save & load, and 16-bit 44.1 kHz stereo WAV export.
- **Customizable Workspace**: multiple themes, accent colors, grid line visibility, and shortcuts (`Ctrl+C`, `Ctrl+P`, `Ctrl+E`, `Ctrl+Z`, `Ctrl+Shift+Z`, `Ctrl+S`).

## Repository Layout

- `src/` — Complete Hexa studio interface, DSP engine, instruments, and effects (React, TypeScript, Vite, Tailwind CSS, Web Audio API)
- `electron/` — Native frameless Windows desktop shell with single-instance lock and working close, minimize, and maximize controls
- `build/icon.ico` — Multi-resolution application icon
- `electron-builder.yml` — Standalone Windows NSIS installer configuration
- `.github/workflows/hexa-alpha-release.yml` — Automated Windows standalone installer build workflow

## Building from Source

Requires [Node.js](https://nodejs.org) 20+.

```bash
# Install dependencies and run in development
npm install
npm run dev

# Build offline production bundle
npm run build

# Build standalone Windows installer (.exe)
npm install --no-save --legacy-peer-deps electron electron-builder
npx electron-builder --win nsis --x64 --publish never
```

## License

Licensed under the [Apache License 2.0](LICENSE).
