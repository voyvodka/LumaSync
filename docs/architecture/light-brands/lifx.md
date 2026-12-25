# LIFX

The vendor's [LAN protocol](https://lan.developer.lifx.com/), for bulbs, strips and matrices: tiles,
candles, ceilings, tubes. There is nothing to set up: a light that is on the Wi-Fi answers. Written from
documents and from what others found on real lights; **none of it has been tried on one here.**

## Talking to a light

- 36 bytes of header, low byte first, no checksum. Reserved bytes in replies are not always zero, and the
  first bulbs set the origin bits: neither is compared.
- **Every message names its light** by serial number, and an answer counts only with the same one. A frame
  that reaches another lamp at a reused address is ignored there. Only the first question of an opening is
  open to anybody, as the documentation asks for a light that is not known yet.
- That first question is the firmware, and it goes alone. Firmware 1 restarts when two questions overlap,
  so such a bulb gets this one and is refused.
- A light on Thread sets a bit in each answer and is refused too, with the word to move it to Wi-Fi: a mesh does not carry a stream.
- Frames and scripts use two source ids. Otherwise the yes to a frame could be taken for the yes to an
  Off with the same number.
- What a product number stands for is a table, `lifx/products.rs`. The vendor's registry carries no
  licence, so the table holds only facts from it, in a form of its own. A product that is newer than the
  table is asked for its grid and then for its zones; one that has neither is a bulb.
- **Some firmware says no** (message 223) to what it does not know, and the rest says nothing: the vendor
  names only the wall switch, other projects expect it from lights too. A no to the question about its colour
  means that it has no light, and it is refused. A light newer than the table that says no to one of the
  two questions and nothing to the other is tried again, because that answer got lost. One that says
  nothing to both is taken for a bulb, or newer bulbs could not be opened. So a matrix whose six answers
  all got lost is painted as a bulb, and its picture does not come back.

## Streaming

- Two frames may wait for their yes, for 250 ms. A newer yes settles the older one, and the waiting
  picture leaves at once.
- Questions often fail while frames come, so the yes to a frame is the sign of life and an answer that is
  missing means nothing. Every 5 s the light is asked for its power all the same, and for its effect:
  switched off in its app, or running an effect somebody started, it says yes to every frame and does not
  show it. A colour chosen there is painted over by the next frame.
- A frame fades over its gap, and not at all when the picture jumped.
- **Black keeps its hue and saturation, grey keeps its hue.** The light fades each of the four values by
  itself, so red that went to a zero in all of them would pass through white.
- White is 6500 K. A lamp without colours gets the picture's luma in the white it already has.
- All LIFX lights together get at most 250 messages a second. One access point gave up at about 300 large
  ones, and a user's bulbs at about 300 small ones.

## Strips

- A message holds 82 zones. The longer strip's first message only stores its part and the last one shows
  both, so there is no tear. That last one asks for the yes.
- 20 pictures a second up to 82 zones, 12 above that and on a Neon. The slower one is what a real strip of
  120 zones runs in daily use, and [glowup](https://github.com/pkivolowitz/glowup) (MIT) warns that a Neon
  wants few pictures. How fast a strip can go nobody has published.
- The oldest Z (product 31) takes one message for each run of one colour, which is too many for a moving
  picture: it is refused. Product 32 and the first Beam (38) need firmware 2.77 for the message with all
  zones.

## Matrices

- A light says its grid itself: width, height, how many buffers, and for each tile of a chain its place and
  its sense of gravity. A message holds 64 cells, in whole rows.
- **A light runs one fade a tile, and any message to that tile stops the fade where it is.** So every
  message carries all cells, and a grid of more than 64 is written to the second buffer without a fade; one
  more message copies it to the one that is shown, with the fade and the question for the yes. Without a
  second buffer the parts go straight to the picture and none is faded.
- 20 pictures a second, 10 above 64 cells, 15 for a chain. Those are rates at which real ones still
  answered in time: a chain offered 20 showed 3 more of them and took twice as long to answer.
- A chain is not faded: nobody has seen how it looks. The documentation allows one copy for all tiles of a
  chain, which would show them at the same moment. Nobody has published that it works on a Tile, so each
  tile gets its own message, and the last one asks for the yes.
- While one tile moves, the others are sent about twice a second. When all stand, each repeat has them all.
- **Cells without an LED** are no zones and stay black: they are listed by product, as lifx-async found them
  by painting whole grids. They are given back as they were. The tip of a Candle is one zone, which goes to
  the first two cells: the documentation names the first, and the second was not among the empty ones.
  Two newer Lunas (275, 276) are taken to be built like the older ones.
- The last cell of a Ceiling shines up. It is a zone at its place in the grid, so it gets the colour of that
  corner.
- **Where the cells are.** A Tile and a Luna know how they hang, each on axes of its own; the others are
  taken as upright, and a correction by hand has to stay possible. The places in a chain are those from the
  vendor's app. Tiles nobody arranged report the same place, or places that overlap, and are laid in a row.
- A Candle and a Tube are round: their grid is unrolled. The lamps of a Mirror run in two rings, which are
  drawn as the grid its messages have.
- From one cell to the next: 25 mm on a Tile, 41 on a Ceiling (from the 33 and 66 cm in the names of two of
  them), 20 on the others. Only the drawing depends on it, and only the 41 is more than a guess.

## Effects of its own

A strip or a matrix can run an effect by itself. It covers every colour the light is sent, so a running one
is stopped first, and only then: a Tile that is off flashes when it is told to stop. The settings are kept
as they came and sent back at the end with another number.

**After an Off the user's effect is gone,** also when somebody else switches the light off. It is not started again when the light ends dark, by an Off or
because it was dark before: some lights flash when they get an order about an effect while they are off. The
light then comes on in the picture that the effect had when it was opened, and the next opening finds no
effect to put back.

A light that still names an effect after it was told to stop is not taken for a person's choice. Only one
that has said once in this session that nothing runs is believed when it names one.

## The end

- An Off is followed by the question whether it is dark: the light says yes first and does it a moment
  later. Then it is given the user's own colour, which it takes while it is off.
- Zones or cells that all have one colour are put back with the message for the whole light. On at least
  one strip only that one lights the white LEDs; the same white sent by zone is mixed from red, green and
  blue.
- **A light that is off may not say how bright its zones are.** Home Assistant's code notes it for strips, and
  switches one on to read it. That would light up a room, so when every zone or cell of a light that is off
  has no brightness, all get the one from the answer about the whole light. If that has none either, they
  get half: the colours are right, and the light does not come on black.
- A running waveform cannot be read and is not put back. A colour that is still fading when the light is
  opened is saved as it is at that moment.

## Sources

The vendor's documentation, and for behaviour what
[lifx-async](https://github.com/Djelibeybi/lifx-async) (UPL-1.0),
[photons](https://github.com/delfick/photons) (MIT) and
[dj-ledfx](https://github.com/anirudhlath/dj-ledfx) (no licence) found on real lights. Facts only; no code
is taken. That a strip that is off hides its brightness is from
[Home Assistant](https://github.com/home-assistant/core/blob/2025.6.0/homeassistant/components/lifx/light.py)
(Apache-2.0). The white LEDs and the pace of a long strip are from
[eave-fx](https://github.com/Shawman511/eave-fx) (MIT). In the test: the vendor's own SetColor example, and
what a real Mini said about itself, as dj-ledfx publishes it. The grids of a real Candle and a real Tube are
from there too; that of one tile of a real chain was posted in the vendor's old forum. The frames of a strip
and of a matrix are laid out by hand from the documented fields, and an encoder that reads the vendor's
`protocol.yml` gives the same bytes. How a turned Tile is numbered is compared with the vendor's
description.

## What only a real light shows

- How fast a strip can go, and whether a bulb is better at 30 a second or at 60.
- Whether one copy shows a whole chain at once, and how a chain looks with a fade.
- How bright a value is. The colours are sent as for a screen; the firmware bends them once more, by how
  much nobody has measured.
- What a light shows after it had no power: assumed is the picture from before.
- Whether a matrix is 80 to 150 ms late, as others read back.
- What a strip or a matrix says about its zones while it is off: their brightness, none, or, as lifx-async
  notes for older strips, one colour for all. In the last case its picture is lost, and nothing shows it.
- Whether a matrix names an effect that does not run. A real Candle and a real Tube both named a flame when
  dj-ledfx recorded them, with the number, the 5 s and the empty palette its own flame starts with, so it had
  most likely started them. If not, a Candle in a plain colour would flicker after every session.
- Which strips have white LEDs that only the message for the whole light reaches.
- A light on Thread, or on Matter firmware: whether it still answers as before.
- How firmware 1 takes a stream. It is refused because it restarts on questions that overlap.
