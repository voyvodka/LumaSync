# Install

You need one light: a [USB LED strip](usb-strip.md), a [WLED device](wled.md) or a [Philips Hue](philips-hue.md)
Bridge. Download LumaSync from the [releases page](https://github.com/voyvodka/LumaSync/releases/latest).

| System | File | Needs |
|---|---|---|
| Windows | `LumaSync_<version>_x64_en-US.msi` or `LumaSync_<version>_x64-setup.exe` | 64-bit Windows 10 or 11 |
| macOS | `LumaSync_<version>_universal.dmg` | macOS 12.3 or newer, Apple silicon or Intel |
| Linux | `.AppImage`, `.deb` or `.rpm` | An X11 session and glibc 2.35 or newer (Ubuntu 22.04, Debian 12) |

The installers are not signed with a Windows or Apple certificate, so the system warns you the first time. Install only a
file you downloaded from the releases page. GitHub shows a SHA-256 for each file there, which you can compare with your
copy.

## Windows

1. Open the installer. If you see "Windows protected your PC", choose **More info**, then **Run anyway**.
2. Windows Firewall may ask whether LumaSync may communicate on your network. Allow it on private networks if you use
   a light on your network. A USB strip works without it.

**Smart App Control** blocks unsigned apps and makes no exception for a single app. Read Microsoft's
[Smart App Control page](https://support.microsoft.com/windows/smart-app-control-faq-285ea03d-fa88-4d56-882e-6698afdb7003)
before you decide to turn it off.

## macOS

1. Open the `.dmg` and drag LumaSync to Applications.
2. Open LumaSync. macOS says it could not check the app. Close the message.
3. Open **System Settings → Privacy & Security**, scroll down and choose **Open Anyway**.

LumaSync needs two permissions, and macOS asks for each when it is first needed:

| Permission | Without it |
|---|---|
| Screen recording, the first time you turn Ambilight on | Ambilight cannot run. Solid colours and effects still work |
| Local network, on macOS 15 and newer | Lights on your network are not found. A USB strip still works |

macOS asks for screen recording once. If you said no, turn LumaSync on in **System Settings → Privacy & Security**,
under **Screen & System Audio Recording** (**Screen Recording** on older versions).

## Linux

```bash
# AppImage
chmod +x LumaSync_<version>_amd64.AppImage && ./LumaSync_<version>_amd64.AppImage

# Debian, Ubuntu
sudo apt install ./LumaSync_<version>_amd64.deb

# Fedora
sudo dnf install ./LumaSync-<version>-1.x86_64.rpm
```

- Sign in to an **X11** session. Screen capture is not supported on Wayland.
- For a USB strip your user must be allowed to open serial ports: `sudo usermod -aG dialout $USER` (on Arch the group is
  `uucp`), then sign out and in.
- LumaSync lives in the tray. GNOME needs an extension, such as AppIndicator Support, to show tray icons.
  Without one, closing the window minimises it.
- Hue keys are kept in the desktop's keyring. Without one they stay in LumaSync's settings file.
- The lights do not react to locking the computer or putting it to sleep.

Next: [First light](first-light.md)
