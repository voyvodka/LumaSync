# Gigabyte board headers

The addressable headers (`D_LED1` to `D_LED4`) of Gigabyte boards with RGB Fusion 2: the ITE chips
IT8297, IT5702, IT8950 and IT5711, over HID feature reports. Facts from
[hyperion.ng](https://github.com/hyperion-project/hyperion.ng) (MIT), tried there on one IT5701 board with
22 LEDs on Windows, and from OpenRGB (GPL, facts only). No code is taken.

- **One light per header:** four on an IT5711, by its product id, two on the others. A report is 64 bytes and carries 19 LEDs. A header takes 1024 LEDs, or 768 when
  each has a white one: the chip passes the bytes on as they come and counts three to an LED.
- **The board says which colour goes first**, a header at a time. A header that was never calibrated gets
  green first, as most strips want. A choice by hand wins.
- The chip has to be told how far to feed. Two headers share that byte, so it is read again before each
  change and only the light's own half is replaced.
- What lies behind the layout is made black once, at the start: the LEDs would keep what an effect left
  there.
- When Windows lights the board as a HID LampArray, the chip is told to stop being one, and to be one again
  at the end. The user has no switch to look for.
- **The strip draws from the board.** Above 2.5 A the picture is dimmed as a whole. An LED counts 1 mA when
  it is dark and 60 mA more when it is white, as in hyperion.ng.

## One switch for all headers

The chip runs effects of its own, and one byte says on which headers they are off. It cannot be read. The app
tells a light which headers of the board it holds: those that are lit, and those that are dark since an Off.

- **The effects are off on the headers we hold and on no other.** A fan on a header LumaSync does not light
  goes on. A header that comes or goes changes the byte, and the others say it with that change from then on.
- It is said again every two seconds, and so is that the board is no LampArray. That takes the light back
  from the vendor's program. **The lowest header that is lit says it for all of them:** each time stops the
  whole cable, and four headers on their own clocks would stop it twice a second.
- **The chip needs 50 ms for the switch**, and a picture sent before that may be lost, on any header. So the
  whole cable rests that long after it. hyperion.ng and OpenRGB say the switch only when it changes.
- A header that is put back gets its effect at once, while the others stay lit and one that is off stays dark.
- **The last header to leave gives the board back to Windows,** if Windows had it: it would paint all headers.
- After an Off the chip knows our LED count and no longer the board's own, and it cannot say that the header is
  off. The app keeps both on disk until the computer restarts, so a later start and end puts the old count
  back, and a header that is off stays dark when another one is lit by an app that was started again.

The effect itself stays in the chip and comes back when the switch does. Nothing is written to flash.

The headers share one cable, and what they share is read before it is changed. So a script of one header
runs as a whole, with no write of another header in between: see
[the README](README.md#what-the-apps-side-has-to-keep).

## What it cannot do, and what only a board shows

- Newer boards that are a LampArray and nothing else are for [`lamp_array`](lamp_array.md).
- To see on a board: whether saying the switch again makes the strip blink; 60 to 120 LEDs at 30 a second
  on Windows; whether the LampArray comes back; what a sleep of the computer leaves.

The frame in the test is the one hyperion.ng's own test expects.
