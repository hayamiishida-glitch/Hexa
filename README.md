# Hexa

Hexa is a lightweight, customizable Digital Audio Workstation built on a single clean **TypeScript + React + Electron** codebase packaged as a standalone offline installer for **Windows**.

## Download & Install

Pre-built standalone installers are generated and published automatically to **Releases** by GitHub Actions (all assets, audio engine, and fonts are bundled inside—no internet required after install):

- **Windows (x64)** — `Hexa-v0.2.0-alpha.1-windows-x64-setup.exe` (wizard installer for `C:\Program Files\Hexa`, Start Menu & Desktop shortcuts, `.dawproject` association, uninstaller)

Every push to `main`/`master` or version tag (`v*`) builds the Windows installer and publishes or updates the corresponding GitHub Release automatically.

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
- **Recording & I/O**: microphone recording, audio hardware & bus selection, `.wav` / `.mid` / `.dawproject` import, `.hexa.json` / `.dawproject` save & load, and 16-bit 44.1 kHz stereo WAV export.
- **Cross-Platform Shortcuts**: works with `Ctrl` on Windows and `Cmd` on macOS (`C`, `P`, `E`, `Z`, `Shift+Z`, `S`).

## Repository Layout

- `src/` — Complete Hexa UI, audio engine, instruments, effects, and offline bundled fonts
- `electron/` — Minimal native desktop wrapper (single-instance lock, window controls, storage manager, mic permissions) and app icons (`icons/icon.ico`, `icons/icon.png`)
- `electron-builder.yml` — Windows standalone installer config
- `.github/workflows/hexa-alpha-release.yml` — Automated Windows build & GitHub Release pipeline

## Local Development & Building

Requires [Node.js](https://nodejs.org) 20+.

```bash
# Install dependencies and launch dev server
npm install
npm run dev

# Install desktop packager (once)
npm install --no-save electron electron-builder

# Build standalone Windows installer
npm run dist:win   # Windows .exe setup installer
```

## Code Signing Policy

Free code signing on Windows is provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). See the full [Code Signing Policy](CODE_SIGNING_POLICY.md) for build provenance, scope, and privacy details.

## License

Licensed under the [Apache License 2.0](LICENSE).
