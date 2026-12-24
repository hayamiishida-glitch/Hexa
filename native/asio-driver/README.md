# Bundled Open-Source ASIO Driver (FlexASIO)

Hexa Studio bundles the official open-source **FlexASIO** universal ASIO driver
([github.com/dechamps/FlexASIO](https://github.com/dechamps/FlexASIO), MIT License)
into the Windows NSIS installer (`electron/installer.nsh`).

Before Hexa installs its application files, Setup checks for existing ASIO drivers
and installs `FlexASIO-Setup.exe` first so low-latency ASIO routing works immediately
out of the box.

Run `node scripts/fetch-flexasio.mjs` (automatically executed by `npm run dist:win`
and `.github/workflows/hexa-alpha-release.yml`) to fetch the official release binary
into `native/asio-driver/FlexASIO-Setup.exe`.
