# First light

LumaSync opens on the **Lights** page and lists the lights it finds. A new install starts in the system's language when
that is English, German, French or Turkish, and in English everywhere else. To change that, open **Settings → General →
Interface language**.

## 1. Add a light

| You have | Do this |
|---|---|
| USB strip | Plug the controller in and press **Light it** beside it. [Details](usb-strip.md) |
| WLED | Press **Light it** beside the device. [Details](wled.md) |
| Philips Hue | Press **Connect**, then the button on the bridge, then **Light it** beside your room. [Details](philips-hue.md) |
| Another brand | Press **Light it** or **Connect** beside it; the page says what else it needs. [Details](other-lights.md) |

It is not there? Press **Not in the list?** and type its address. On macOS, press **Search** first.

## 2. Say how your LEDs run

Hue skips this step. For a strip LED setup opens by itself; until it is done the strip is lit in one colour.

1. Type the number of LEDs on your strip (metres × LEDs per metre) and press **Place them**. For a WLED device the number is
   already there.
2. Check the picture against your screen. The amber line starts at the first LED and shows which way the light runs. Point at
   an edge to change its number.
3. Press **Test on strip**: green is the first LED, white runs along the strip and blue marks the corners.
4. Press **Save**. The strip follows your screen.

## 3. Turn it on

The light comes on by itself. **Off** and the other modes are on the Lights page. On macOS, allow screen recording when the
system asks.

With more than one screen, choose the one to follow under **Followed screen**, at the foot of Outputs on the Lights page.

## After that

- Closing the window keeps LumaSync running. Its icon is in the menu bar (macOS) or the notification area (Windows, Linux).
  Choose **Quit LumaSync** from the icon's menu to stop it, or change **Settings → General → Close button**.
- **Settings → General → Start at login** starts it with your computer, without opening a window.
- **Solid** gives one colour or a white, **Effect** gives moving light, and a scene sets everything with one press.
- The **Room** page is optional. Put your TV and Hue lights where they stand, and each Hue light follows the part of the
  picture it stands next to.
- Another light: **+** on the Lights page.

Something did not work? See [Troubleshooting](troubleshooting.md).
