# HID LampArray

Any device that shows itself as a LampArray (HID usage page `59`, usage `01`): what Windows calls Dynamic
Lighting. Keyboards, mice, laptops, some mainboards, and the light behind Philips Evnia monitors. The rules
are those of the HID Usage Tables, section 26. The report descriptor in the tests is that of Microsoft's
[ArduinoHidForWindows](https://github.com/microsoft/ArduinoHidForWindows) (MIT), and the device they run
against behaves as its firmware does. [macEvnia](https://github.com/funk4d/macEvnia) (MIT) drives a monitor
at 50 a second this way. No code is taken from either.

- **The report descriptor is read, not assumed.** The usages are fixed; the numbers of the reports, where
  each field stands and how many lamps a report takes are the device's choice. Microsoft's sample counts
  from 1, an ASUS laptop from `41`. A device whose descriptor lacks what is needed is refused before
  anything is written.
- **Some devices do not answer right after a write.** So everything is read before the first one, a moment is
  let pass before that, because another program may have written last, and at the end a device that is lit
  is not asked again. After a crash it has to be.
- **An answer has to name its lamp.** The device goes on to the next lamp by itself, and Windows asks over
  the same counter.
- No value is higher than the lamp's own count of levels: a device may ignore the whole report. The
  intensity is at its highest for any colour, which is 1 on some devices and 255 on others. A lamp of one
  fixed colour gets its intensity alone.
- A frame is as many reports as it takes, back to back; the last one says that it is whole. The device's
  shortest interval is kept between two frames, and between taking the lamps and the first one.
- **One colour on all lamps is one report**, so an Off on a keyboard is one and not thirteen. Not above 255
  lamps: Microsoft's sample counts them in one byte there and would never come back.
- The last report is filled with lamps that were in the one before. macEvnia found that a slot left empty
  can be taken for lamp 0.
- **Lamps have true places**, so the device is a surface. A device that puts all lamps in one spot is a
  chain.

## What it is called

Its brand is Windows' name for lights of any maker, so the device's own name comes first and "Dynamic Lighting" under it. A
Logitech G733 has its lamps on a device that Windows' Virtual HID Framework makes up, and that says "HID VHF Driver" for every
such device. Then the name is what the USB device above it reports, found by the same vendor and product id
(`hid/hardware.rs`). The maker comes from the vendor id where `MAKERS` has it (`hid.rs`). A light saved under the driver's
name gets the real one when the device is listed next; a name the user gave stays.

## Windows

While Windows lights the device, two writers would fight. The app reads Windows' switch and hands it over;
it is never written. With the switch on the light is not opened, and the user is told where to turn it off.
A switch turned on later ends the light in the same way, and one turned off brings it back: the app watches it,
since the device says nothing.
When Windows lets go, it gives the device back to its own effect without a word, so the lamps are taken
again every two seconds.

At the end the device gets its own effect back. One that has none goes dark.

## What it cannot do, and what only a device shows

- A descriptor with fields that are not whole bytes, or with updates as output reports, is refused. No
  device is known to have either.
- Of two arrays behind one door, which Linux can show, the first is driven.
- To see on a device: who wins with the switch on; whether it corrects the colours itself (they are sent as
  a Windows app would send them); whether a keyboard with 100 lamps keeps up at 30 a second; which way
  round the lamps behind a monitor are told.
- Some laptops take every report and show nothing until their maker's program has run.
- **It says what it is** (`LampArrayKind`, usage `07` of the attributes). Keyboard, mouse, game controller and chassis
  are kept, and headset, microphone and speaker, which Windows
  [lists](https://learn.microsoft.com/uwp/api/windows.devices.lights.lamparraykind) as 11 to 13. A peripheral, a scene, a
  wearable, furniture and art can each be too many things, so they say nothing ([`light-looks.md`](../light-looks.md)).
