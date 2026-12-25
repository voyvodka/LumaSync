# MSI board headers

The addressable headers (`JRAINBOW1` and `2`, on newer boards `JARGB_V2_1` and `2`) of MSI boards with
Mystic Light, over HID feature reports. Facts from
[hyperion.ng](https://github.com/hyperion-project/hyperion.ng) (MIT), tried there by its author on one
B760 board with 130 to 150 LEDs on Linux, and from OpenRGB (GPL, facts only). The list of boards is taken
from hyperion.ng and carries its notice.

- **One light per header.** The first takes 200 LEDs, the second 240. A frame is one report of 725 bytes,
  whatever the strip's length.
- 13 ms between two reports, written or read, before and after each.
- **Nothing goes to flash.** The settings of the board are one report of 185 bytes, and a 1 in the last one
  writes them there. It is set to 0 in whatever is read, from the board or from disk, before anything can
  send it. OpenRGB warns that these controllers could once be broken by software.
- A board that answers with another length has other settings and is left alone.
- What the user had is that whole report. It is sent back at the end and read once more: the light is
  settled only when the board says that the modes are the old ones.
- **The strip draws from the board.** Above 2.5 A the picture is dimmed as a whole. An LED counts 1 mA when
  it is dark and 60 mA more when it is white, as in hyperion.ng.

## Two headers, one report

A header takes colours only when the board's own lights are in that mode as well, and all of it is one
report. The app tells a light which headers it holds: those that are lit, and those that are dark since an Off.

- **Only the headers we hold are switched over.** The other keeps its effect, as in hyperion.ng. The lights on
  the board itself are dark for that time.
- What the user had is saved with each of the two lights. The second one finds the board switched and takes
  it from the first.
- A header that is put back gets its effect at once while the other stays lit. The last one to leave sends the
  whole report as it was.
- It is made black before that, as in hyperion.ng: a header without an effect would keep our last picture.
- **A header that is off stays off,** and so the board's own lights stay dark, also when the other one is put
  back.
- **What a crash left is recognised, however long ago:** the settings are then exactly what we would set for
  the headers we hold. A restart of the computer ends that mode, so it cannot be an older one.
- After an Off the app keeps what was saved on disk until the computer restarts, so a later start and end puts
  all of it back.

The settings are said again every ten seconds, because another program may have changed them and the stream
cannot read. Both headers share one cable, and the settings are read before they are changed. So a script of
one header runs as a whole, with no write of the other in between: see
[the README](README.md#what-the-apps-side-has-to-keep).

## Which board it is

The product id names the board. Newer boards share `0DB0:0076` and begin their USB serial number with the
board's: `7D9022120204` is an MS-7D90. One that is not in the list, or whose serial number cannot be read, is
refused. Fourteen boards have the first header only, by hyperion.ng's list, and the second is not offered on
them: a mode for a header a board does not have is not known to be safe. PRO B760M-VC (`7D37`) has fans on the
second.

## What only a board shows

Whether saying the settings again makes the strip blink; frames on Windows; what a sleep of the computer
leaves.

The frame in the tests, and what each header has in the settings, are those hyperion.ng's own test expects.
