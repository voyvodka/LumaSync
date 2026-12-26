# Nanoleaf over Wi-Fi

Panels, the 4D strip behind a TV, and the Essentials that speak Matter over Wi-Fi. All of them take the
vendor's stream version 2, over the
[API for panels](https://nanoleaf.atlassian.net/wiki/spaces/nlapid/pages/2789310530) and the
[API for Essentials](https://nanoleaf.atlassian.net/wiki/spaces/nlapid/pages/2296381472). Essentials
over Thread or Bluetooth have no stream and are not found.

**The user** holds the power button for 5 to 7 s, and the app pairs. Essentials and the Skylight have no
such button: "Connect to API" is pressed in the Nanoleaf app, on Essentials after "Enable API" has been
switched on. `pair` tells button from app by the model in the mDNS record.

**Its answers name it by another number than the id it is found by.** So the app takes the id from the mDNS record at
its address and looks for the light by that when its key is refused: `light-host.md`, "The search".

## The stream

- A frame is a count, then id, red, green, blue, zero and a fade per light, high byte first. 183 lights
  fit one datagram, and a frame may name any subset, so each datagram of a long string stands alone.
- **One light that is not there and the whole frame is dropped.** That was measured on Essentials and
  looks like a frozen light.
- One fade for the whole datagram: two of them in one have frozen an `NL72K1`. It is 0, and one step of
  100 ms only on the first panels (`NL22`), which get ten frames a second, and not over a cut.
- Colours are sRGB bytes; the light has its own curve. That was compared by eye on a Canvas.
- The brightness set in the vendor's app also dims the stream. It is 100 while we stream.
- The mode command switches a light on. Frames alone do not, so a light switched off stays off.

| | Frames a second | Why |
|---|---|---|
| `NL22` | 10 | above 20 its controller locks up for seconds, says a widely used driver |
| Other panels | 20 | in daily use on Shapes and Elements |
| Essentials, 4D | 30 | up to 60 without visible harm on one string |

The vendor's page for panels says never more than 10. Nobody has shown harm at these rates, and nobody has
shown that every frame is drawn.

## Which lights there are

- Panels list their lights with a place. One without LEDs, a controller or a connector, is left out **by
  its type and never by its number**: id 0 is the controller of Shapes and the first light of the 4D and of
  Essentials. A type this build does not know is taken as lit, with the measures of Shapes.
- Places turn by minus the orientation set in the vendor's app, y up. That is checked against one
  photographed wall, which also gave the test its numbers. Others report a picture turned by half, so a
  correction by hand has to stay possible.
- Millimetres per unit differ by family: 1.60 for the first panels, 1.50 Canvas, 1.716 Shapes and
  Elements, 1.81 Lines, 1.667 Skylight.
- **The 4D is a chain.** Its places are a drawing on a grid, with two segments in one spot at some
  corners, so they give an order and no shape. It begins at the bottom centre and goes left.
- Essentials have numbers from 0 and a `/length`. **That count can be wrong:** a string of ten said ninety
  until it lost power. Of the count that worked before and the one it says now the smaller one is used. A
  string that was really made longer is told by hand.

## Whose light it is

The name of the effect says who has it.

| It says | It means |
|---|---|
| `*ExtControl*` | our stream |
| no name, `colorMode` `effect` | our stream on Essentials 5.2, or an effect never saved: left open, and counts as ours |
| `*Dynamic*` on `NL22` | the same doubt |
| the scene or colour from before | a power cut: the stream is entered again |
| another scene or colour, or off | a person: left alone |

- The same scene chosen again by hand reads like a power cut. That is not solved.
- **What a power cut leaves is known for a scene only:** one string came back with the scene it had before
  the stream. One that showed a plain colour may wake with a scene saved long ago. A short cut then reads
  like a person's choice, and the light waits for a press; one so long that the light counted as silent
  opens it again. Should it wake with an effect that has no name, it would pass for our stream and be called
  lit.
- Panels say all of it in one answer. Where the first answer lacks the state or the scene, as on
  Essentials, the two are asked in turn every 2.5 s, and only a second pair that says the same decides.
  Half a pair says nothing either way.
- After a lost network a light may still stream when it is read again. What it showed before is then taken
  from the disk.
- **Somebody who chose another scene gets their own brightness back,** because the full one is ours. If it is
  no longer 100, somebody has set it and it stays. A light that was switched off keeps the 100: every order
  about its state switches it on.
- `leave` reads first: a choice made in the seconds since the last question is not undone, and gets the own
  brightness back in the same way. It sets the
  brightness, then the scene or colour, which ends the stream, and the power last, because each of the
  others switches the light on. A light that was off therefore shows its own colour for a moment.
- An effect that was never saved (`*Static*`, `*Dynamic*`) cannot be asked for again. The light goes to
  the last colour it says it had.
- White is set like the other values, `ct` in a `PUT` to `/state`. The vendor's page for Essentials has a
  second way, a `PUT` to `/state/ct` whose body it prints with the name `on`; that looks like a misprint and
  is not used.
- The 4D's camera mode is `*Emersion*`. It is read and put back with its own command.

The answers differ by firmware and all forms are read: a scene as a bare name or as an object, a first
answer without the state. The serial number in the API is another one than the id in the mDNS record, so
`look` names no identity. A reset changes the id. A token goes into a path, so one with anything but
letters and digits is refused.

## Left out

- Pairing without the vendor's app, with the printed Matter code. It is known for one model and one
  firmware, and each try leaves a login behind.
- Stream version 1. The first panels take version 2 since 2019.
- Several lights of one Sync+ group: a 4D that leads others sends to them itself, and two senders make them
  flicker. Nothing in their answers shows it.

## Only a real one shows

What a light that showed a plain colour wakes with after a power cut; which frames are drawn and how late;
hours without a frame (30 s are known to be safe); what the buttons do to a stream; whether the 4D follows;
whether a long string tears between two datagrams; from which side a Skylight's places are seen; the types
and sizes of Blocks.

## Sources

Facts only, no code. The two vendor pages above;
[ha-leafstream](https://github.com/funkadelic/ha-leafstream) (MIT), whose session with an `NL73K3` is the
one controlled test of the stream; [light-sync](https://github.com/hicham-bouchikhi/light-sync) (MIT) for
an `NL72K4`; [nanoleaf-claude-usage](https://github.com/crstian19/nanoleaf-claude-usage) (MIT) for the
photographed wall; [ha-nanoleaf](https://github.com/Drakknar/ha-nanoleaf) (MIT) for the 4D's mode;
[HyperHDR](https://github.com/awawa-dev/HyperHDR/pull/1608) (MIT) for the mixed fades;
[Hypercolor](https://github.com/hyperb1iss/hypercolor/pull/575) (Apache-2.0) for the curve;
[lg-hue-sync](https://github.com/adeze/lg-hue-sync) (MIT) for the order of the 4D;
[SignalRGB's driver](https://gitlab.com/signalrgb/nanoleaf) (no licence) for the limit of the `NL22`.

The frame in the test is the vendor's example for panels. Its example for Essentials is printed wrong: it
counts four lights, gives three, and shows the red one as cyan. The test has it as the page's table says.
