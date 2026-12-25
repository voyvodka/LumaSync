# AWA (HyperSerial)

The firmwares [HyperSerialESP32](https://github.com/awawa-dev/HyperSerialESP32) and
[HyperSerialPico](https://github.com/awawa-dev/HyperSerialPico), both MIT, for boards that people build
themselves. The facts are from their source and from
[HyperHDR](https://github.com/awawa-dev/HyperHDR) (MIT), which drives them.

- Adalight's head with a `w`: `Awa`, the count less one high byte first, those two XOR `55`. Then the
  colours and three sums over them, all modulo 255: the plain one, the sum of the sums, and one of each
  byte XOR its place, where the place is one byte and starts again. **A last sum of `41` goes as `AA`**,
  because an `A` could be taken for the start of the next frame.
- **It is not Adalight.** This firmware drops `Ada`, and an Adalight sketch drops `Awa`. So the board is
  asked first: a head with a check byte that cannot be right makes it print `Awa driver`.
- A frame with a wrong sum is not shown. The makers count one to five in a hundred at 2 000 000 baud and
  250 LEDs. The picture goes out three times when it changes, so a lost one is repaired a few
  milliseconds later.
- **DTR goes by the chip.** A Pico (`2E8A`) and an ESP32-S2 (`303A`) have USB of their own and a Pico reads
  nothing while DTR is low. Behind a CH340, CH9102 or CP210x a high one resets the board.
- **A strip with white LEDs gets three bytes too.** There are two other heads: `AwA` carries a calibration,
  `AWa` a fourth byte. The firmware for such strips works out the white from red, green and blue with
  values for its own kind of white LED, which this app does not know. An older one drops `AWa`, and `AwA`
  would replace those values.
- **The gap is the cable's alone.** The firmware takes the next frame while it shows one, which is what the
  speed is for, so it gets none of the time other boards need above 115 200.
- 2 000 000 baud is the firmware's default; a Pico takes any speed. A CP2102 ends at 1 000 000, so there
  the speed is set by hand and the gap follows it.

More than 4096 LEDs are dropped. The firmware has no time-out for the picture: when the app stops, the
last one stays, so an Off is a black picture. A build for an ESP32 with a power relay (`LED_POWER_PIN`)
cuts the strip after 5 s without data, so a still picture has to be sent more often than that. Its red,
green and blue are put into the strip's order by the firmware, so the colour order stays as it is.

The bytes in the test are from the tests of [Backbloom](https://github.com/valburkin/Backbloom) (MIT) and
[Hypercolor](https://github.com/hyperb1iss/hypercolor) (Apache-2.0). No code was taken.

Only a real board shows whether every ESP32 answers within the 2 s after the port was opened, how many
frames are lost at full speed behind each adapter, and whether an ESP32-S3 or C3, whose ids are not in
the list, can be used.
