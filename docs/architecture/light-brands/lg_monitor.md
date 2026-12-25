# LG monitor lights

The ring of 48 LEDs behind UltraGear monitors with "Sphere Lighting": 27GN950 and 38GN950
(`043E:9A8A`), over HID. The monitor's USB cable has to be plugged in. Facts
from [27gn950controller](https://github.com/subraizada3/27gn950controller) and
[HaloSync](https://github.com/jiunbae/halosync) (both GPL), OpenRGB (GPL) and SignalRGB's plugins (no
licence): facts only, no code. HaloSync has driven two 27GN950 at 30 a second; the 38GN950 has the same USB
id, is said to be the same, and nobody reports a try.

**The 38GL950G (`043E:9A57`) is not looked for.** The other projects call it the same and untested, and
SignalRGB finds its light on another usage page, `FF00` and not `FF01`. A wrong byte can crash the monitor,
so it waits for somebody who has one.

- A frame is 153 bytes in three reports of 64, each with a zero in front.
- **No colour byte is 0.** SignalRGB's author reports that a 0 can crash the monitor, so black goes out as
  1, which hardly shows.
- 30 a second, and a still picture twice a second: without frames the monitor falls back to a colour of its
  own, after a time nobody has measured.
- **Off switches the light off.** A black picture would turn into that colour a moment later.
- **At the end the first of the user's own colours is chosen.** Which mode was on cannot be read, and that
  colour is what the monitor shows anyway when no picture comes. If the light was off before, it is on
  afterwards.
- The mode is set once per session and not repeated: the monitor may keep each change in its memory, as it
  does with its other modes.
- The monitor never answers.

It is offered as a chain of 48 and not as a ring in space, because the sources disagree on where the first
LED is: SignalRGB has it at the top, HaloSync at the bottom, and both go on to the left. The user chooses
the corner, as for a strip.

## What only a monitor shows

Where the first LED is; how long it waits for a frame; whether a mode survives a power cut and how often it
may be written; whether 60 a second work; the 38GN950 at all. LG's own program should be
closed.

The orders in the test are those of 27gn950controller. The red frame is computed from the layout, and its
check byte by hand.
