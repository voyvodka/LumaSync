# Robobloq

Monitor strips sold as Robobloq, SyncLight, DX-Light, Quiklight and Ambibox, over HID `1A86:FE07`.
Facts from [ambibox](https://github.com/agentkyo/ambibox-led-ambilight),
[hyperion.ng](https://github.com/hyperion-project/hyperion.ng),
[SyncRGB](https://github.com/Tonic-Jin/SyncRGB) and
[EdgeGlow](https://github.com/schoolex/EdgeGlow), all MIT.

**It can hang until it is replugged**, and everything here follows from that:

- An LED it does not have is never named. The count is asked and a longer layout is cut.
- A frame is at most 24 runs, which is two reports, at 30 a second. Reports of hangs begin near 180
  reports a second. Neighbours that differ least are joined, weighted by their length, so hard edges
  stay where they are.
- The reports of a frame follow each other at once. A pause of a few milliseconds loses the frame.
- It is not asked anything while it streams. Unread answers are suspected in one hang.
- `81`, `91` and `95` are never sent: two of them rewrite its settings, one has stalled it.
- A write that hangs while the device is listed is not a pulled cable, and the user is told the
  difference.

A report is 65 bytes with a zero in front, always: on Linux a missing one eats the first byte of the
report. The strip is told not to type its maker's address, which it does like a keyboard. LEDs behind a
shorter layout are named black, because whether an unnamed one keeps its colour is not known. Its USB
serial number is the same on every unit; the id in its info answer is not.

Up to firmware 1.0.2 it gets another message: see [`robobloq_serial`](robobloq_serial.md), the same strips
with a serial port.

It cannot say what it showed. When the app stops, it keeps the last picture.
