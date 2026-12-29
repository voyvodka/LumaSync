# What a light looks like

A light has one look, a word of `HUE_FIXTURES` in `src/shared/contracts/roomMap.ts`, wherever it is shown: the found row,
Lights, Devices, the compact window, the room. In a list it is a small drawing (`LookMark`) in the colour the light has
now, in the room a model. A press on the drawing opens the pictures the room's card has.

## How it is known

The first that says something counts (`src/features/looks/model/lookFacts.ts`):

1. **The user's pick**, `look` on the light's row. Only `update_light` writes it; what a light says of itself goes to
   `known`, so nothing learned can write over it. A word this build does not know is left on file and read as none.
2. **What the device says**: `LampArrayKind` of a HID LampArray, the device type of an OpenRGB controller (`partKind`).
   That is one word, so a model may say it closer, a keyboard without a number block or a wheel among the controllers,
   and never something else.
3. **The catalogue**, `src/shared/contracts/deviceModels.json`: the USB product, then a maker's code (a Govee SKU, a
   Nanoleaf `NL42`, a LIFX product number), then a model's name, the longest first since a "K70 TKL" is no "K70", and last a plain word such as
   "headset". A short name without a number counts only beside its maker: "Viper" is a mouse of one and memory of another.
   Peripherals are looked for in what a LampArray or OpenRGB says alone: elsewhere the name is the user's, and "Speaker
   left" on a string of lights says where it hangs. A dock or a stand is not the thing it holds.
4. **The brand**, where all its lights are one thing.
5. Else it is a small device, or a strip for a Govee, which makes lamps alone, and the page that added it asks "What is this?" with pictures. Passing it over is fine.

A wrong guess is worse than none, so a model goes into the catalogue only where its kind is certain. A name that two kinds
share stays out.

A strip and the Hue area have one look each and no picker. **A Hue lamp keeps its look where it stands**, as `fixture` of
its records in the open room, since the bridge knows the lamp and not the room; the lists read it from there and a pick in
a list is written there, as an edit by hand (`editByHand`), so that no program's undo takes it back. For a light of another brand the room reads the row, and so does Rust (`with_looks` in
`models/light_places.rs`), because how far a lamp reaches goes by what it is. The
place on file keeps what the light was without a pick as it was put there, and no edit of the room writes that anew: a
pick written there would stay after the user went back to automatic.

## Whether it is a device

A keyboard or a headset lies in a place of its own and takes the whole picture (`room-map.md`, "A device with lights in it").
**That goes by the look the light has, never by the `fixture` in the room**, which may be from before anybody knew: a
headset was once saved as lines of light on the wall.

- The room shows each lamp as what its light is (`withLooks`), so whatever asks about a shown light asks that.
- `settledLights` moves one whose place was found for a lamp (`laidAs`, else `fixture`) to where a device lies, once. One
  that was laid out as a strip becomes a lamp there and carries its strip (`strip`), which comes back as it was once the
  light is none. It goes along with the room's size (`alsoCarried`), and counts as the room's own when rooms are changed. Only a pick, a stated kind or a match in the catalogue does that, never a guess: what hangs on a board's
  header says nothing of itself and is a strip. It runs as the room opens and at every change of it or of
  the lights, so a pick made in a list with the room closed is followed at the next opening. It is nobody's edit and no
  step to undo. A place that is locked stays, and stays
  once it is unlocked (`laidAs`); a word there that this build does not know moves nothing.
- Rust works the look out for itself (`lights/looks.rs`), from the same catalogue: it samples with no window open. Both are
  tested on one list of names (`lightLooks.json` among the contracts' fixtures). Where only the brand says something, the look in the
  room stands.

## The catalogue's facts

Gathered in December 2026 from makers' and shops' pages (Logitech, Razer, Corsair, SteelSeries, HyperX, ASUS, MSI, NZXT,
Lian Li, Keychron, Govee), Govee's product pages for its SKUs, the
[Yeelight documentation](https://yeelight.readthedocs.io), openHAB's binding pages, Twinkly's help pages and LIFX's
own [product list](https://github.com/LIFX/products). The product numbers are from the
[USB ID list](http://www.linux-usb.org/usb.ids). Each model name was found on a
public page or in a search result for it, not all of them opened; one that comes in two sizes is left out.
Nothing is copied from a GPL or unlicensed project. WiZ names its module and not the lamp, so it has no codes.

## Cost

The names, the drawings and the pictures are chunks of their own: the first is read once a light of another brand is
there, the last as the picker opens. The colours are the room's own feed at 5 a second (`state/liveColours.ts`), painted
into the drawing without a render, and asked for only while a list is on screen. Rust gives that feed to one page at a
time, so two lists that are shown together would take it from each other.
