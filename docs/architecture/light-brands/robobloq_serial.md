# Robobloq on a serial port

The same monitor strips as [`robobloq`](robobloq.md), with a controller that is a serial port:
`1A86:FE0C`, 115 200 baud. The messages are the same and come from the same code; there are no reports to
cut them into. Facts from [OpenDX](https://github.com/ayhamo/OpenDX) (no licence, facts only), which was
tried on a strip of 63 LEDs, and
[robobloq-backlight](https://github.com/Invictaz1303/robobloq-backlight) (MIT), tried on 71.

- **A KVM adapter has the same id and types what it is sent on another computer.** The port is opened only
  when its product name is `WSB Serial`. That is the name the device itself gives over USB. **Windows lists
  the port as "USB Serial Device (COM5)"**, and the serial library hands over that one: see "What the app's
  side has to keep" in the [README](README.md). Until the app reads the real name the strip is not found
  there, and the check must not be loosened for it.
- **Its answers cannot be checked.** The length byte says 13 for 25 bytes and the last byte is no sum, and a
  wrong count can hang the strip. So it is asked twice and has to say the same.
- It is no keyboard, so there is no address to keep it from typing.
- 24 runs and 30 frames a second, as on the other model. This one has taken one run for each of its LEDs
  at 30 a second, and slowed the port down when it got more. That it then never hangs is not shown: the
  same notes tell of a freeze that did not come back.
- `91` stalls the port and is never sent.
- **Up to firmware 1.0.2 it knows no `SC` frame.** Both models then get the runs in an `86` message, 11 of
  them at most, so that one message is a whole picture. The maker's program sends several of them, 20 ms
  apart. Nobody has shown it on such an old strip.

The buttons on its box say nothing over USB, so a choice made there is not noticed. It keeps a brightness
of its own, which also dims our picture; it is left as the user set it. When the app stops, the last
picture stays.

**Closing the port throws away what is still queued**, a last black picture too, and a frame gets no answer.
So an Off ends with the info question: once that is answered, everything before it has been read.

Only a real one shows whether finer pictures are safe for hours, and whether an old firmware takes `86`
thirty times a second.
