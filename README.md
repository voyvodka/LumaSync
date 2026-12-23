# LumaSync

[![Website](https://img.shields.io/badge/Website-lumasync.app-f59e0b.svg)](https://lumasync.app)
[![CI](https://github.com/voyvodka/lumasync/actions/workflows/ci.yml/badge.svg)](https://github.com/voyvodka/lumasync/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/voyvodka/LumaSync?color=f59e0b&label=Release)](https://github.com/voyvodka/LumaSync/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform: macOS | Windows](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-lightgrey.svg)](#platform-support)

**Website:** [lumasync.app](https://lumasync.app)

LumaSync is a native desktop app that mirrors your screen to WS2812B LED strips, WLED devices and Philips Hue entertainment areas in real time. A single calibrated room map drives per-edge LED layouts and Hue channel placement; all processing stays on your machine, with no account and no telemetry. It goes online only for updates and to find a Hue Bridge.

It combines a React + TypeScript frontend with a Rust/Tauri runtime to keep the UI responsive while handling native desktop behavior.

## Screenshots

Compact tray-sized mode (320×480) and full workspace mode (900×620) — amber Rev 07 design language, same state shared across both layouts.

<p align="center">
  <img src="docs/screenshots/compact-lights.png" alt="LumaSync compact lights view" width="300" />
  <img src="docs/screenshots/full-lights.png" alt="LumaSync full lights view" width="520" />
</p>

## Features

- **Ambilight**: real-time screen capture drives LED strips and/or Hue lights simultaneously, with per-LED edge sampling anchored to the room map
- **Philips Hue**: DTLS 1.2 PSK entertainment streaming, channel position editor, zone auto-derivation from room map
- **Room map editor**: drag-and-drop canvas with furniture, TV anchor, and USB strip objects; Hue channels overlaid on normalized coordinates
- **Multi-monitor capture**: pick which display feeds the lights; resolution changes are followed while it runs. If the captured display is unplugged, choose the mode or a display again
- **Color correction**: per-channel R/G/B gamma, Kelvin white-balance, and saturation trim — tuned once, for every output
- **Solid color**: RGB + brightness push to USB and Hue with debounced 50 ms update
- **LED calibration**: edge counts, gap, corner ownership, start anchor, direction — persisted per layout
- **Firmware profiles**: LumaSync-native framing out of the box; Adalight profile for off-the-shelf microcontrollers
- **Target-aware pipeline**: choose USB, Hue, or both per mode; hot-plug detection with suggestion banner
- **Compact, stays out of your way**: lives in the tray; opens as a 320×480 panel for quick scene changes or a 900×620 full view for calibration, on demand
- **Runtime HUD**: with **Live stats** on, the status bar shows live FPS and the processing time per frame (not the delay of the display or the lights)
- **Native notifications**: OS-level toast for connection, stream, and update events; permission banner asks once and never re-prompts
- **Resilient shell**: global error boundary catches render faults and offers a localized restart/logs card instead of a white-screened tray window
- **Auto-updater**: GitHub Releases with minisign signature verification

## Tech Stack

- Frontend: Vite, React 19, TypeScript (strict), Tailwind CSS
- Desktop runtime: Tauri v2, Rust
- Testing: Vitest + Testing Library, Cargo test
- Package manager: Bun

## Supported Hardware

### USB Controllers

Microcontrollers using the following USB-to-serial chips are supported:

| Chip | USB ID |
|------|--------|
| CH340 (WCH) | `1A86:7523` |
| CH341 (WCH) | `1A86:5523` |
| FTDI FT232R | `0403:6001` |
| FTDI FT232H | `0403:6014` |
| CP2102 (Silicon Labs) | `10C4:EA60` |
| CP2104 (Silicon Labs) | `10C4:EA70` |
| PL2303 (Prolific) | `067B:2303` |
| Arduino Uno R3 | `2341:0043` |
| Arduino Uno (original) | `2341:0001` |

Baud rate: 115200. LumaSync ships with two firmware profiles:

- **LumaSync-native** (default): `0xAA 0x55` header, LE LED count, gamma-corrected RGB triplets, XOR checksum. A matching firmware sketch ships with the companion hardware repo.
- **Adalight**: the widely-used `"Ada"` header format, compatible with off-the-shelf WS2812B controllers and existing Adalight firmware builds.

Profile is selected per device in the Devices section.

### Philips Hue

- Hue Bridge (gen 2+) on the local network
- At least one configured **Entertainment Area** in the Hue app
- macOS only: `macos-private-api` is required for fullscreen calibration overlays — the app requests this automatically

## Platform Support

| Platform | Status | Notes |
|----------|--------|-------|
| macOS | Full support | Primary development target. `macos-private-api` enabled for fullscreen overlays. |
| Windows | Full support | USB and Hue features work. Windows Graphics Capture powers the capture pipeline. |
| Linux | X11 sessions (v1.5+) | Wayland is not supported, and the lights do not react to lock or sleep. X11 capture via xcap. Requires glibc 2.35 or newer (Ubuntu 22.04, Debian 12, or later), GTK 3, WebKitGTK 4.1, `libudev`, and `libgbm`. |

## Getting Started

### Prerequisites

- Bun 1.4+
- Node.js 22.23.4+, 24.22.1+ or 26.12.1+ (vitest, wdio and the Tauri CLI still run under Node)
- Rust toolchain (stable)
- Tauri platform prerequisites for your OS

### Install

```bash
bun install
```

### Development

```bash
bun run tauri dev
```

### Build

```bash
bun run tauri build
```

## Common Scripts

- `bun run dev`: run web-only Vite dev server
- `bun run tauri dev`: run desktop app in development mode
- `bun run typecheck`: run TypeScript type checks (no emit)
- `bun run lint`: alias for typecheck
- `bun run test`: run frontend unit tests once
- `bunx vitest`: run frontend tests in watch mode
- `bun run verify:shell-contracts`: validate Rust command handlers match frontend contract definitions
- `bun run check:rust`: run Rust `cargo check`
- `bun run check:frontend`: run every check that needs no Rust build (types, lint, contracts, translations, budgets)
- `bun run check:all`: run `check:frontend` and `check:rust` together

## Project Structure

- `src/`: React application and feature modules
- `src/shared/contracts/`: cross-layer contract definitions
- `src-tauri/src/commands/`: Rust Tauri command handlers
- `docs/`: debugging, manual, and architecture notes (`docs/architecture/README.md`)

## Documentation

- Debugging guide: `docs/debugging.md`
- Contributing guide: `CONTRIBUTING.md`
- Code of Conduct: `CODE_OF_CONDUCT.md`
- Security policy: `SECURITY.md`
- Support guide: `SUPPORT.md`
- Changelog: `CHANGELOG.md`

## Contributing

Contributions are welcome. Please read `CONTRIBUTING.md` before opening a pull request.

## Security

If you discover a security issue, please follow the process in `SECURITY.md`.

## License

[MIT](LICENSE) © 2026 voyvodka
