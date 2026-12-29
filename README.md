# LumaSync

[![Website](https://img.shields.io/badge/Website-lumasync.app-f59e0b.svg)](https://lumasync.app)
[![CI](https://github.com/voyvodka/lumasync/actions/workflows/ci.yml/badge.svg)](https://github.com/voyvodka/lumasync/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/voyvodka/LumaSync?color=f59e0b&label=Release)](https://github.com/voyvodka/LumaSync/releases/latest)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/License-GPL--3.0--or--later-blue.svg)](LICENSE)
[![Platform: Windows | macOS | Linux](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](#platform-support)

LumaSync makes the lights behind your screen follow the picture. It drives USB LED strips, WLED, Philips Hue, Govee,
Nanoleaf, WiZ, Twinkly, Yeelight and more from Windows, macOS and Linux. Your screen is processed on your computer: no account, no cloud, no telemetry. It goes
online only for updates and to find a Hue Bridge.

**Website:** [lumasync.app](https://lumasync.app) · **Guides:** [docs/guide](docs/guide/README.md)

<p align="center">
  <img src="docs/screenshots/full-lights.png" alt="The Lights page: Ambilight running, scenes, and a USB strip and Hue switched on" width="560" />
  <img src="docs/screenshots/compact-lights.png" alt="The compact window with the same modes, scenes and brightness" width="220" />
</p>

## Get started

> This page and the guides describe version 2.0, which is not released yet. In 1.5.4, the download below, some names and
> pages differ, and a USB strip on Adalight firmware stays dark until you choose **Adalight** under **Firmware Profile** on
> the Lights page.

1. **[Download](https://github.com/voyvodka/LumaSync/releases/latest)** the file for your system. The installers are not signed
   with a Windows or Apple certificate, so both systems warn you; [Install](docs/guide/install.md) shows what to press.
2. Open LumaSync and follow the steps at the top: add a light, say how your LEDs run, turn on Ambilight.
   [First light](docs/guide/first-light.md) goes through them.
3. Stuck? [Troubleshooting](docs/guide/troubleshooting.md) ·
   [Ask a question](https://github.com/voyvodka/LumaSync/discussions)

## What it does

- **Ambilight:** a strip follows the edge of the picture; Hue lights follow the part they stand next to. With more than one
  screen, choose which one to follow.
- **Solid and Effect:** one colour or a white, or one of sixteen effects such as fireplace and aurora.
- **Scenes:** a whole look with one press. Use the suggested ones or save your own.
- **LED Setup:** draws your strip round the screen: how many LEDs on each edge, a gap for the stand, the first LED and the way
  it runs.
- **Room:** an optional plan of your room that places your TV and Hue lights.
- **Colour correction:** gamma per channel, white point, tint, saturation and how dark areas are lit, one setting for
  every light.
- **Stays out of the way:** lives in the tray or menu bar, as a small window or a full one, and turns the lights off when you
  lock the computer or it sleeps (Windows and macOS).
- **Updates:** checks GitHub for new versions; only an update signed with the project's key is installed.

## Supported lights

| Light | What you need |
|---|---|
| USB strip | A WS2812B or WS2811 strip on a controller with one of the chips below, running Adalight firmware, at 115200 baud or the faster speed its sketch was built for. SK6812 RGBW needs LumaSync v1 firmware, which you write yourself. [More](docs/guide/usb-strip.md) |
| WLED | Any WLED device on your network. [More](docs/guide/wled.md) |
| Philips Hue | A square Hue Bridge or a Bridge Pro, and colour lights that can be in an entertainment area. [More](docs/guide/philips-hue.md) |
| Govee, Nanoleaf, WiZ, Twinkly, Yeelight | A colour light on your Wi-Fi. Some have to allow it in their maker's app first. [More](docs/guide/other-lights.md#on-your-network) |
| Nanoleaf, Skydimo, Lytmi and other USB kits | The strip on a USB port, with its maker's program closed. [More](docs/guide/other-lights.md#on-usb) |
| Lights in your computer | A strip on an ASUS or Gigabyte mainboard, devices for Windows' Dynamic Lighting, and what [OpenRGB](https://openrgb.org) lights. [More](docs/guide/other-lights.md#in-your-computer) |
| ESPHome, Tasmota, DDP, sACN | A controller whose address and number of LEDs you type. [More](docs/guide/other-lights.md#on-your-network) |

| USB chip | USB ID |
|------|--------|
| CH340 (WCH) | `1A86:7523` |
| CH341 (WCH) | `1A86:5523` |
| FTDI FT232R | `0403:6001` |
| FTDI FT232H | `0403:6014` |
| CP2102, CP2104 (Silicon Labs) | `10C4:EA60` |
| CP2105 (Silicon Labs) | `10C4:EA70` |
| PL2303 (Prolific) | `067B:2303` |
| Arduino Uno R3 | `2341:0043` |
| Arduino Uno (original) | `2341:0001` |

LumaSync works with Philips Hue. It is not made or approved by Signify, the maker of Philips Hue, or by
any other maker named here.

> **Flashing light:** a film, a game or an effect can make the lights change fast. That can cause discomfort and, in people
> with photosensitive epilepsy, seizures. If you feel unwell, turn the lights off at once.

A new strip starts on what its controller says it runs, and on **Adalight** when it says nothing. The other choice,
**LumaSync v1**, is for firmware you write yourself against the
[serial protocol](docs/architecture/serial-protocol.md); no LumaSync firmware is published yet.

## Platform support

| Platform | Notes |
|----------|-------|
| Windows | 64-bit Windows 10 and 11 |
| macOS | 12.3 and newer, Apple silicon and Intel |
| Linux | X11 sessions only; Wayland is not supported, and the lights do not react to lock or sleep. Needs glibc 2.35 or newer (Ubuntu 22.04, Debian 12, or later), GTK 3, WebKitGTK 4.1, `libudev`, and `libgbm` |

## Tech Stack

- Frontend: Vite, React 19, TypeScript (strict), Tailwind CSS
- Desktop runtime: Tauri v2, Rust
- Testing: Vitest + Testing Library, Cargo test
- Package manager: Bun

## Development

### Prerequisites

- Bun 1.4+
- Node.js 22.12+, 24+ or 26+ (vitest and the Tauri CLI still run under Node)
- Rust toolchain (stable)
- Tauri platform prerequisites for your OS
- Windows: a full Perl such as [Strawberry Perl](https://strawberryperl.com/), because the first build compiles OpenSSL from
  source. Run it from PowerShell; the Perl of Git Bash cannot build it

### Install

```bash
bun install
```

### Run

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
- `bun run lint`: type checks and Biome
- `bun run test`: run frontend unit tests once
- `bunx vitest`: run frontend tests in watch mode
- `bun run verify:shell-contracts`: validate Rust command handlers match frontend contract definitions
- `bun run check:rust`: run Rust `cargo check`
- `bun run check:frontend`: run every check that needs no Rust build (types, lint, contracts, translations, budgets)
- `bun run check:all`: run `check:frontend`, the third-party notices check and `check:rust`

## Project Structure

- `src/`: React application and feature modules
- `src/shared/contracts/`: cross-layer contract definitions
- `src-tauri/src/commands/`: Rust Tauri command handlers
- `docs/`: user guides (`docs/guide/`), debugging, and architecture notes (`docs/architecture/README.md`)

## Documentation

- User guides: [`docs/guide/`](docs/guide/README.md)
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

LumaSync is free and open source under the [GNU General Public License, version 3 or later](LICENSE) © 2026 voyvodka.
You may use, change and share it; a version you pass on has to stay open under the same licence. No trademark rights in
the name and logo are granted. Versions 1.0.3 to 1.5.5-rc.6 remain under the MIT License. Details: [NOTICE.md](NOTICE.md).
