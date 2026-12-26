# First light

LumaSync opens as a small window and shows one step at a time at the top. A new install starts in the
system's language when that is English, German, French or Turkish, and in English everywhere else. To
change that, press the **Full window** button in the title bar, then **Settings → General →
Interface language**.

## 1. Add a light

Press **Devices** in the step at the top. The window grows and lists what it found.

| You have | Do this |
|---|---|
| USB strip | Plug the controller in and press **Add** beside it. The strip blinks; answer whether it did. [Details](usb-strip.md) |
| WLED | Press **Add** beside the device, or type its address. [Details](wled.md) |
| Philips Hue | Press **Add a bridge**, **Search**, **Pair**, then the button on the bridge. [Details](philips-hue.md) |

## 2. Say how your LEDs run

Hue skips this step. A strip is lit in one colour until you have done it.

1. Press **LED setup**.
2. Type the number of LEDs on your strip (metres × LEDs per metre) and press **Place them**. For a WLED device the number is
   already there.
3. Check the picture against your screen. The amber line starts at the first LED and shows which way the light runs. Point at
   an edge to change its number.
4. Press **Test on strip**: green is the first LED, white runs along the strip and blue marks the corners.
5. Press **Save**.

## 3. Turn it on

Press **Turn on Ambilight**. On macOS, allow screen recording when the system asks.

With more than one screen, choose the one to follow under **Followed screen**, at the foot of Outputs on the Lights page.

## After that

- Closing the window keeps LumaSync running. Its icon is in the menu bar (macOS) or the notification area (Windows, Linux).
  Choose **Quit LumaSync** from the icon's menu to stop it, or change **Settings → General → Close button**.
- **Settings → General → Start at login** starts it with your computer, without opening a window.
- **Solid** gives one colour or a white, **Effect** gives moving light, and a scene sets everything with one press.
- The **Room** page is optional. Put your TV and Hue lights where they stand, and each Hue light follows the part of the
  picture it stands next to.
- To see the steps again: **Settings → Help → Setup guide**.

Something did not work? See [Troubleshooting](troubleshooting.md).
