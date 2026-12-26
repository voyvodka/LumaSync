# Troubleshooting

Look at the line at the top of the window first. It says what is wrong and, where it can, offers the button that helps.

## Nothing lights up

| Light | Check, in this order |
|---|---|
| USB strip | The strip's own 5 V supply, with its ground on the controller's ground. The data wire at the **DIN** end. Then **Firmware** on the strip's page: try the other one and press **Blink** |
| WLED | The device's own page in your browser opens, and it is on the same network |
| Hue | The bridge shows **Ready** in Devices, an area is chosen, and no other app is using it |

Then check that the light is switched on under **Outputs** on the Lights page.

## The controller does not show up in Devices

1. Try another cable. Some USB cables only charge.
2. Windows: the driver of the USB chip may be missing. Device Manager shows the controller with a warning sign.
3. Press **Not in the list?**. A board listed there has a USB chip LumaSync does not know yet: press **Try** if it is
   your strip's, and [tell us about it](https://github.com/voyvodka/LumaSync/issues/new?template=hardware_request.md).

**The strip says "Could not open":** often another program has the port. Close it, such as the Arduino IDE, and press **Try again**.

**Linux, "No permission to open the port":** `sudo usermod -aG dialout $USER`, then sign out and in.

## Ambilight does not start or stays black

- **macOS:** turn LumaSync on in **System Settings → Privacy & Security → Screen & System Audio Recording**.
- **Linux:** sign in to an X11 session. Wayland is not supported.
- **Only one app or website is dark:** protected video, as many streaming services use, may reach LumaSync as a black
  picture.
- **A notice says that your screen isn't connected:** the lights stay dark until it is back, then return by themselves. To
  follow another screen instead, press **Use …** in the notice.
- **Wrong screen:** choose it under **Followed screen**, at the foot of Outputs on the Lights page. It is there with more
  than one screen, in Ambilight and while the lights are off.

## Colours or places are wrong

- Red shows as green or blue on a USB strip: **Colour order → Find order** on the strip's page.
- Light on the wrong side: open LED Setup, press **Test on strip**, and move the first LED or turn the direction round.
- Part of the strip stays dark: the LED count is too low, or the strip needs a second connection to its supply.
- Lights go dark with the black bars of a film: turn on **Ignore black bars** in Ambilight's settings on the Lights page.
- Colours differ between lights, or have a tint you did not ask for: **Colour → Adjust** on the page of the strip or the
  bridge. It is one setting for every light, and **Reset to defaults** clears it.

## Lights lag or stutter

- A long USB strip gets fewer pictures a second. Give it a faster **Speed**, which its sketch must be
  built for, or use WLED. [More](usb-strip.md#long-strips)
- **Response** in Ambilight's settings: **Intense** is the fastest.
- Turn on **Settings → Appearance → Live stats** to see the frame rate beside your lights on the Lights page.

## An on-screen overlay will not go away

Choose **Close Stuck Windows** (**Close Overlays** up to version 1.5) from the menu of LumaSync's icon.

## macOS asks for the keychain password after an update

LumaSync is not signed with an Apple certificate, so macOS treats each version as a new app and asks again before it hands
out the Hue keys. Choose **Always Allow**.

## Get help

1. **Settings → Help → Diagnostics → Copy** copies the version, your system and what is connected. It has no addresses, device
   ids or keys.
2. **Settings → Help → Report an issue** opens a form in your browser. Paste the diagnostics there.
3. If you are asked for the log: **Settings → Help → Log folder → Open folder**. Read it before you share it: it can contain
   the addresses and names of your devices.

Questions and ideas: [Discussions](https://github.com/voyvodka/LumaSync/discussions).
