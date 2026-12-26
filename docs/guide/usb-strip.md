# USB LED strip

## What you need

- A strip whose LEDs are set one by one: WS2812B or WS2811. A strip with one colour for its whole length cannot follow the
  screen.
- A controller with a USB chip LumaSync knows (below), or one you say yes to, running **Adalight** firmware. LumaSync starts at 115200 baud;
  if your sketch was built for another speed, choose it under **Speed** on the strip's page.
- For an SK6812 RGBW strip, Adalight is not enough: it shows wrong colours. It needs firmware you write yourself from the
  [LumaSync serial protocol](../architecture/serial-protocol.md); LumaSync has none to download yet.
- A supply of its own for the strip. A WS2812B LED draws up to 60 mA at 5 V in full white, so 100 LEDs need 6 A. LED Setup
  shows the most your strip can draw. Do not run a long strip from the USB port.

Connect the supply's ground to the controller's ground, and the controller's data pin to the end of the strip marked
**DIN**. The arrows on the strip point away from that end.

| USB chip | ID |
|---|---|
| CH340, CH341 | `1A86:7523`, `1A86:5523` |
| CP2102, CP2104 | `10C4:EA60` |
| CP2105 | `10C4:EA70` |
| FTDI FT232R, FT232H | `0403:6001`, `0403:6014` |
| Prolific PL2303 | `067B:2303` |
| Arduino Uno | `2341:0043`, `2341:0001` |
| CH9102 | `1A86:55D4` |
| ESP32-S3, ESP32-C3 by their own USB | `303A:1001` |
| Raspberry Pi Pico | `2E8A:000A` |

A board with another USB id is listed under **Not in the list?** as "Unknown USB device". Press **Try** and say that it is
your strip: LumaSync opens it at every start from then on, until you forget the strip or give it
another device; a board without a serial number is asked about again in another socket. Say so only of your strip's
controller. Another device, a printer say, can stop what it is doing. If the board works, please
[tell us its id, which the form says how to find](https://github.com/voyvodka/LumaSync/issues/new?template=hardware_request.md), so the next user is not asked.

## Add it

1. Plug the controller in and press **Light it** beside it: on the **Lights** page for the first light, under **Devices → Add a
   light** for every later one. It is called "USB device" there, because LumaSync cannot tell a strip from a printer.
   LumaSync asks the controller what it runs, which takes a few seconds.
2. LED setup opens; continue with [First light](first-light.md).

A controller that does not answer starts on **Adalight**, which most ready-made controllers run and which cannot answer. The
strip's page says so under **Firmware**, where you can change it.

## Settings on the strip's page

| Row | Use it when |
|---|---|
| Firmware | The strip stays dark although it is connected |
| Speed | Your Adalight sketch runs at another speed than 115200 baud. **Check speed** listens whether the controller answers there |
| LED chip | Your strip has a separate white LED: choose SK6812 RGBW. It needs LumaSync v1 firmware |
| White LED | An SK6812 RGBW strip looks too warm or too cool in white: choose the colour of its white LED |
| Colour order | Red shows as green or blue. **Find order** works it out in three steps |
| Colour | The colours do not match your other lights. It applies to every light |
| Health check | You want to know which step fails. With Adalight it checks the port alone, because Adalight does not answer; at another speed than 115200 it listens for the controller too |

## Long strips

USB at 115200 baud carries about 23 pictures a second to 164 LEDs, and fewer to a longer strip. If you can set the speed in
your Adalight sketch, build it for a faster one, such as 500000, and choose the same under **Speed**. Otherwise, use WLED.

The app uses one strip at a time, USB or WLED, together with Hue.
