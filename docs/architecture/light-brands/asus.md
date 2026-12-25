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

To see on a board: 60 to 120 LEDs at 30 a second on Windows; Armoury Crate running beside; a header on
older firmware; what a sleep of the computer leaves.
