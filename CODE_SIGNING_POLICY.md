# Code Signing Policy

This policy documents how official **Hexa** desktop binaries are built, reviewed, and signed for Windows.

## Certificate Authority & Program

Free code signing for Hexa is provided by [SignPath.io](https://about.signpath.io/), using a certificate issued by the [SignPath Foundation](https://signpath.org/).

Windows displays **SignPath Foundation** as the verified publisher on signed Hexa installers.

## Open Source License

Hexa is released under the OSI-approved [Apache License 2.0](LICENSE) with no proprietary components or commercial dual-licensing.

## Team Roles & Security

- **Committers and Reviewers:** `hayamiishida-glitch` (project maintainer)
- **Approvers (Release Signing):** `hayamiishida-glitch`
- **External Contributions:** All pull requests from external contributors require maintainer review before merging into `main`.
- **Account Security:** Maintainers with push, review, or signing access must enable multi-factor authentication (MFA) on GitHub and SignPath.

## Build & Signing Pipeline

- Signed binaries are built exclusively in public **GitHub Actions** runners from verified commits in this repository via [`.github/workflows/hexa-alpha-release.yml`](.github/workflows/hexa-alpha-release.yml).
- No local developer builds are ever submitted for release signing.
- Signing requests are only submitted from release tags (`v*`) or explicit maintainer-triggered workflow runs after automated lint, build, and packaging verification checks pass (`npm run lint`, `npm run build`, and `npm run verify`).
- SignPath independently verifies that submitted artifacts originate directly from the trusted GitHub Actions workflow before applying a signature.

## Scope — What Is Signed

- **Signed:** Official Windows standalone setup installer (`Hexa-v*-windows-x64-setup.exe`) published on GitHub Releases.
- **Not Signed:**
  - Pull request, draft, and local developer builds
  - Unsigned historical/alpha releases published prior to SignPath onboarding
  - Unmodified upstream third-party binaries bundled inside the Electron runtime (Chromium / Node.js libraries)
  - macOS builds (currently paused)

## Integrity Verification (Checksums)

Every GitHub Release includes a `SHA256SUMS.txt` file generated directly from the final published installer artifact. Users can verify any downloaded installer with:

```powershell
Get-FileHash .\Hexa-v*-windows-x64-setup.exe -Algorithm SHA256
```

## Privacy & Network Policy

Hexa is an offline-first Digital Audio Workstation:

- **No telemetry, analytics, tracking, or advertisements** are included in the application.
- All audio processing, project storage, synthesis, and bundled fonts run completely locally on the user's computer.
- **Optional Update Check:** The desktop app can check GitHub Releases over HTTPS only (`api.github.com` / `github.com` / GitHub release asset hosts) for newer versions and verifies downloaded installers against `SHA256SUMS.txt` using SHA-256 before offering installation.
- **No automatic secret collection or external data uploads** are performed.
