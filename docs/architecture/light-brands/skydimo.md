# Skydimo

Monitor strips with a serial cable, 115 200 baud.

- `Ada`, a zero, the count high byte first, then red, green, blue. **The count is the count**, not one
  less as in Adalight, and there is no checksum. Two disassemblies of the vendor's program and a capture
  of 65 LEDs agree ([Aurora](https://github.com/claudiosv/aurora), MIT;
  [hyperion.ng issue 1764](https://github.com/hyperion-project/hyperion.ng/issues/1764)).
- The strip goes dark after about 4 s. 250 ms is the vendor's own refresh.
- `Moni-A` is answered with `SK`, the model, a comma, seven raw bytes and a line end. The raw bytes can
  hold a line end too, so the answer is never read by lines.
- `1A86:7523` is also the chip of 3D printers and most Arduino clones. Only a port the user chose is
  asked, and later only the same device there (`light-host.md`, "Who owns a port").

- **It says its model, and that brings the count:** `SK0124` has 54 LEDs. The table is the one in the maker's
  program, as three projects read it ([skydimo-rs](https://github.com/AirboZH/skydimo-rs), MIT, has 13 of
  its models, and two others all 41 with the same numbers). `SK0410` is cut to length and is not in it. A count
  set by hand wins, and a model that is newer than the table asks for one.
- DTR stays low, because a high one resets an Arduino behind the same chip.

Only a real strip shows when it goes dark to the second, and whether one of more than 255 LEDs reads the
high byte of the count, as the maker's program writes it.

Which corner the first LED sits in depends on how the strip was mounted.
