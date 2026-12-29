# OpenRGB

A client for the SDK server of a running OpenRGB, written from its
[public document](https://gitlab.com/CalcProgrammer1/OpenRGB/-/blob/master/Documentation/OpenRGBSDK.md).
OpenRGB and the published Rust clients are GPL: facts only, no code.

- **One light per controller**, over one connection.
- Protocol 3 is asked for. It is the first with all that is needed, and later versions only add fields.
- **A controller's number moves** when the server's list changes, so a light is known by its name and
  serial number, or its location where it has none. After "list changed" no frame leaves until the
  controller at that number has said who it is; otherwise it could light another device. The notice can be
  lost while a script runs, so `enter` and every check ask who stands there. Two of a kind that share even
  their location are the first and the second of that name.
- The server says what each controller is, by the numbers of its device types. Those `PartKind` has are
  kept: motherboard, memory, graphics card, keyboard, mouse, mouse pad, headset and its stand, gamepad, speakers. The
  numbers are those of the list in the document, as published Rust clients name them too.
- A controller whose description makes no sense is left out, and the others keep their places.
- **Only a controller with a mode that takes a colour per LED is offered**, and it is put into that mode by
  its number. The server's own order for this (`1100`) would also take a mode with one colour for the whole
  device. A mode the device writes to its flash by itself is not used: every picture would wear it.
- **A keyboard is a surface.** A controller that is one matrix and nothing else has its keys 19 mm apart
  where the server says they are. All others are a chain, and so is a keyboard whose length was set by hand.
- The controller's mode says who has it. A mode with one colour per LED takes our frames. Any other is a
  lost session when it ran before us, and else a person's choice in OpenRGB. After a crash the same tells
  our picture from the user's.
- A frame names every LED, black past the layout's end.
- Before, the running mode is kept as the server wrote it, and goes back the same way. Colours go back
  too where the mode has one per LED.
- Off is black, sent by `leave` itself to the controller found by its name: the lane's black picture is
  held back while the list is in doubt. The controller stays in its direct mode.

## Orders and answers

Orders are not answered. The server keeps a queue for each controller, and only what is asked about that
controller waits in it; the number of controllers is told at once. So `enter` and `leave` end with a
question about the controller, and an end counts only when it says that it runs in the old mode.

**A slow controller sets the pace.** The server takes a frame only when the one before has been written, and
keeps all that come meanwhile. A memory module needs about a tenth of a second for one, so thirty a second
would fall further behind for as long as the light is on. A question goes out behind each frame, and no more
than two are open. The newest picture then follows, and a fast controller still gets thirty a second.

TCP has no messages, so the card says where one ends (`Framing`). The byte example in the test is
computed from the document, not captured. How the server queues was read in its source.

## What it cannot do, and what only a real server shows

- A mainboard is one light, also when two strips hang on two of its headers. A light for each zone would
  need lights of one connection that know of each other.
- The user has to give each header its length in OpenRGB; a zone without LEDs shows nothing.
- A device LumaSync also drives itself has two writers. The app must not offer it twice.
- To see on a server: real rates of memory modules; versions before 1.0, whose queue was a single one; what
  the server does while it searches for devices.
