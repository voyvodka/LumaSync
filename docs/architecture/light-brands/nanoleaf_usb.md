# Nanoleaf on USB

The PC Screen Mirror strip (`37FA:8202`, `NL82K2`) and the Pegboard Desk Dock (`37FA:8201`, `NL82K1`), over
HID. Written from the
[vendor's page](https://nanoleaf.atlassian.net/wiki/spaces/nlapid/pages/2615574530) and from what others
measured on both. No other product id of this kind is known.

**The user** plugs it in and closes the Nanoleaf app: two programs that write to it paint over each other.

- A message is a type, a length with its high byte first, and a value. The answer has the type with `80`
  added and an error code in front. A message is cut into reports of 64 bytes with a zero before each. The
  cut falls inside a colour, and the last report is filled up.
- **Green goes first.** The vendor's page says red; every working driver says green.
- The length is asked, always. Strips of 48 and of 75 zones exist.
- **One frame at a time.** The next one waits for the answer, because two under way at once have cost
  answers, and an answer nobody reads hangs the dock. A lost one is given up after 250 ms. A question is
  left out while a frame waits, for the same reason; the other way round, a frame that falls due within the
  few milliseconds a question takes is still sent beside it. An answer carries no number, so one that came
  after its 250 ms would be taken for the next frame's, until the picture rests. Nobody has reported one
  that late, and to wait for it would double the pause after every lost one.
- The dock answers before it draws. It is clean at 40 frames a second and flashes at 45, so it also gets
  25 ms between two frames. The strip draws first and needs 21 ms for 48 zones and 31 for 75. It gets
  31 ms, and more when it is longer.
- **The dock resets when it draws too much.** A frame with a mean byte of 110 is known to be safe. The
  limit is set in light and not in bytes, so that no picture passes it; a picture of few strong colours is
  dimmed more than it would have to be. It counts the dock's own 64 zones: under a longer layout
  all of its light may fall on them, so a wholly bright picture gets darker than it has to.
- It takes colours only while it is on and its brightness is not zero. Both are read, set, and put back:
  the brightness also holds for its own scenes. The end never switches it on. When the app is gone its power
  button works again, and a strip switched off after a crash stays off.
- Only seven types are ever sent. Early versions of the vendor's page had others that erase it.

## Whose light it is

- While a computer talks to it, its buttons do nothing but send a notice. That is dropped: it is no answer
  and no word on whose the light is. **A press therefore has no effect while we stream.**
- "Are you on?" is asked every 3 s, and never beside a frame: two messages under way at once have cost
  answers. The core keeps that, see `in_flight`. Off means that another program switched it off,
  and it is left alone. It then refuses frames too. One refused frame is asked about and forgiven if the
  device is on; after two in a row it is left alone, on or not. A colour from another program cannot be
  seen; ours covers it within a second. A device somebody switched off keeps our full brightness, because
  setting it may switch the device on; it can get its own back once one has been seen to stay off.
- Its own scene is chosen with its button and cannot be asked for, so it is not put back.
- **What it shows when we stop is not settled.** The vendor and one owner say the last picture stays; two
  others saw its own scene come back after a while. Perhaps it shows the scene last chosen with the button,
  and the last picture where none ever was. A frame a second keeps it ours either way.
  **So one that is forgotten is switched off** (`HOLDS`): its button brings its scene back, and a picture nobody can change
  would be worse.
- Off is a black picture and then the power. At the end of the app it keeps the last picture, like every
  strip, or goes to its scene.
- A cable pulled while it is lit leaves its brightness at full. What it was before is kept until it is plugged
  in again, and put back at the end.

## Only a real one shows

What it shows after we stop, after the computer sleeps, and on a port that keeps its power; whether its
curve is sRGB, which is taken over from the Wi-Fi panels; how bright the dock can really be; whether it
ever refuses a single frame while it is on, or answers later than 250 ms; whether
setting the brightness of one that is off switches it on; whether two
messages ever share a report, which is read anyway; more than 75 zones.

## Sources

Facts only, no code. [pegboard-lights](https://github.com/henrimuldre/pegboard-lights) and
[nanoleaf-pegboard-linux](https://github.com/mirairoad/nanoleaf-pegboard-linux) (both MIT) for the dock:
its frame, its supply and its unread answers. The test of the second has the colour bytes that ours are
compared with, green first; the test of the first has the head only.
[nanoleaf](https://github.com/sashusha/nanoleaf) and
[nanoleaf-usb](https://github.com/The-Doolittle/nanoleaf-usb) (both MIT) for the strip.
[SteamOS-Utility-Center](https://github.com/caed1994/SteamOS-Utility-Center) (GPL-3) for the dock's
40 frames and
[Nanoleaf-Screen-Mirror-for-KDE](https://github.com/SpinGiantCRM/Nanoleaf-Screen-Mirror-for-KDE)
(non-commercial) for the strip's times and the lost answers.
