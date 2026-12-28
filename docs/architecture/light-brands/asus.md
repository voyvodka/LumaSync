# ASUS board headers

The addressable RGB headers of ASUS boards, through the board's own HID controller. Facts from
[hyperion.ng](https://github.com/hyperion-project/hyperion.ng) (MIT), tried there on a B550-F.

- **One light per header.** They share the controller, and a report names its header.
- 65 bytes a report, 20 LEDs each. A flag on the last one shows the frame, another adds 256 to the first
  LED.
- Which effect channel feeds a header is asked. A guess left the header of one board dark. Some boards also
  answer the choice of a channel, before the question about it, with nothing in it; that answer is passed
  over. Older firmware does not say at all, and only there hyperion.ng's guess is used.
- After "Off" in the vendor's program the output lies below every effect; ten reports lift it.
- On Windows every program that has the board open hears the answers to all of them, so an answer is
  compared with its question.
- **The strip draws from the board.** A picture above 2.5 A is dimmed as a whole. An LED counts 1 mA when it
  is dark and 60 mA more when it is white, as in hyperion.ng.
- The board cannot say what it showed, and how many LEDs hang on a header the user has to say.

## Boards this driver cannot find

**Only boards whose light controller is a USB device (`0B05`) are found.** The generation before, X370 and Z270 to X470 and
Z370 by [OpenRGB's note](https://gitlab.com/CalcProgrammer1/OpenRGB/-/blob/master/Documentation/SMBusAccess.md), has it on the
SMBus inside the board, which a program reaches only through a driver of the system. LumaSync brings none: on Windows
OpenRGB needs PawnIO and administrator rights for it.

A **ROG STRIX B350-F GAMING** shows no `0B05` device in Windows. OpenRGB asks every ASUS board on the SMBus and has no list of
their names (`ENESMBusControllerDetect.cpp`). Its reports on this one disagree with a yes on Windows: one owner
[lights it on Linux and not on Windows 10](https://gitlab.com/CalcProgrammer1/OpenRGB/-/issues/5465) (February 2026, open), another
[is not found](https://gitlab.com/CalcProgrammer1/OpenRGB/-/issues/947) (2021, open), and a third
[has it among lit devices](https://gitlab.com/CalcProgrammer1/OpenRGB/-/issues/4444), without a word on the system. So the page says
"if OpenRGB lists your board" and promises nothing.

To see on a board: 60 to 120 LEDs at 30 a second on Windows; Armoury Crate running beside; a header on
older firmware; what a sleep of the computer leaves.
