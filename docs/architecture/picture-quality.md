# Picture quality

From the pixels of a captured frame to the colours an output is given: black borders, sampling, the
scene stage, smoothing, colour correction, and what is drawn instead of captured. Where the frame comes
from is in [`capture-source.md`](capture-source.md), when a colour is sent in
[`output-timing.md`](output-timing.md); [`capture-and-pipeline.md`](capture-and-pipeline.md) is the way
in.

Implementation in `src-tauri/src/commands/lighting_mode/frame_pipeline.rs` and the files it calls:
`sampling.rs` and `sampling/`, `smoothing.rs` and `effects/` beside it, `ambilight_capture/borders.rs`,
`ambilight_scene.rs`, `led_calibration.rs` and `led_output/correction.rs`.

## Decisions

**One frame, a stage per light.** The pipeline holds one `Stage` (`frame_pipeline/stage.rs`) per light it
drives, whatever the light is: what it reads of the picture, its own scene-stage state (a strip's
spread and lean are its own lights', not the room's) and its own smoother at its output's own pace. The
frame-wide parts are shared — the border cache, the scene stage's view of the frame and its α, and an
effect's clock — so one light more adds its sampling and smoothing and nothing else, and each runs
exactly as it would alone. Kinds of light differ in one thing, what
they read (`Reads`):

- `Strip`, the edge of the picture beside each LED, or a box round it. It is read in `sample`, while
  the worker still holds the frame source.
- `Points`, a place on the picture for each zone, with how far it looks round there and how much of
  the whole picture's ambience it takes. It is read in `analyze`. Hue is a stage of points
  (`hue_sample_table` places them); a bulb or a wall of panels is another, and costs no new path.

Hue's stage stands behind those the worker asked for and is there without a stream too, with no points:
a stream comes and goes while the worker runs, and the lamps glide on from what they showed. Two things
are its own: the pipeline corrects it (`hue_colors`), because Hue's sender takes corrected light, so
`strip` never hands it out; and it is smoothed under an effect. A stage without zones is given no target.

The worker gives each output its own sink and send gate,
steps when any of them is due, counts one send per step however many strips took it (strips of different
lengths rarely share a step, so `send_fps` reads close to their sum), and
reports the slowest strip's cost.

**Every sampler crops the same black borders.** `BlackBorderCache` re-detects letterbox and pillarbox bars
at most every 0.5 s, and the strip, the scene stage and Hue all sample inside those insets: `FrameSampler`
keeps every LED's and every lamp's window out of the bars, so on a 2.39:1 film the top and bottom LEDs
take the picture's edge instead of black. `AmbilightFramePipeline::sample` is where the cache is
refreshed, because it is the first thing the pipeline sees of a frame; the consumers therefore read one
answer per frame, however many strips sample it. From
the per-LED sampler in 1.4.0 until this was fixed the strip sampled the whole frame while Hue was cropped.
These edges are deliberate:

- The detector reads what real films put in the bars, not only clean black
  (`detect_black_borders`). A black frame — a fade, a cut through black — measures nothing
  (`None`) and the crop stays. On a flat dark edge the threshold follows that edge's own black, so
  limited-range video's 16 is still bar; an uneven one (a dim game, a dark interface) keeps the
  fixed threshold, and an edge brighter than 24 means no bar. A line is picture only with two
  samples on it, so a cursor or one bright pixel in a bar is not. Bars come in pairs: a dark band
  on one side only is a dark shot, and a pair that disagrees takes the shallower depth, so no
  picture is cropped — except a bottom bar whose extra content, however many lines, stays in the
  middle of the width with bar again above it, which reads as subtitles and takes the top's depth.
- The cache moves an axis — the letterbox rows or the pillarbox columns, each on its own — only when three
  reads in a row agree on a new depth to within a scan step (about 1.5 s), so a subtitle or a shot does
  not make the edge LEDs jump; the first read after detection is switched on, or of a picture of another
  size (another display, another resolution), is taken at once, and time is the frames' own
  (`captured_at`). When the crop moves, the scene stage skips that frame's change measure
  (`forget_previous_frame`): a histogram read in a different rectangle would look like a cut.
- **A settled letterbox is held while something is written over its bottom bar.** No single frame can
  tell a line across the bar's edge from picture, and two lines, or one across the edge, used to pull
  both bars in to the text, so the top *and* bottom LEDs went dark for as long as somebody spoke. The
  cache knows what the frame does not: while the top bar still stands and nothing at the bottom reaches
  the outer 7.5 % of the width (`BarRead::bottom_free`), a shallower crop is not taken. Content at the
  sides or a top bar that is gone ends it after the usual three reads. The price: a picture that keeps
  its top black and lights only the middle of its bottom keeps the crop it came with.
- Steps are shares of the frame, not pixels (`scan_step`: 80 along an edge), for the detector, the
  scene stage's pass and the Hue window alike, so a smaller captured frame is read as finely.
- **An LED beside the picture shows what is next to it.** The picture's rectangle used to be stretched
  over the whole side, so every side LED moved when the crop did and none sat beside what it showed.
  Now an LED keeps its place on the screen, and one beside a bar takes the picture's nearest edge —
  the sides of a letterbox, the top and bottom of a pillarbox. Hyperion offers both and stretches by
  default; Hue lamps still spread over the picture, having a place in the room and not on the screen.
- The setting is read after capture, so switching detection off reaches the lights one frame after
  the scene stage.
- The worker's warm-up frame is sampled before the pipeline exists and is never cropped; the
  strip's smoother fades away from it over roughly the first second.
- A synthetic test frame is mostly black and the detector would crop it. Test patterns stay exact
  only because `start_led_test_pattern` builds its payload from `AmbilightPayload::default()`,
  which leaves detection off.

**A display in HDR reads as the same desktop without it.** Windows hands such a display over as light,
in units of 80 nits (`capture-source.md`, "A display in HDR is captured in floating point").
`reduce_windows/tone.rs` turns the small picture into the sRGB codes everything after it reads, so
nothing else knows of HDR:
- The light is divided by that of ordinary white, which the user sets in Windows. Up to three quarters of
  white a pixel then has the code it would have without HDR, to within one, whatever the slider says.
- What is brighter is taken in ever less, `0.75 + 0.25 · (1 − e^(−(x − 0.75) / 0.25))`: white itself comes
  to 0.91 of the light (code 244), one and a half times white to 0.99, five times to 1. A highlight can so
  be told from paper, for 3.7 L\* of white. There is no table to choose and nothing to set.
- One share for all three channels, by the brightest. Each on its own would turn a bright orange yellow.
- A channel below zero is a colour outside sRGB, and becomes nothing. So does what is no number, which a
  program can leave in its picture.
- It is done after the card has averaged, on some 130,000 pixels instead of 8 million, and because light
  averages before a curve and not after it. A star of 2,000 nits on one pixel in sixteen is as much light
  as a flat 125 nits, and reads as that.

**What a light samples is a mean of light.** `lighting_mode/sampling.rs` and `sampling/`. A code is not
an amount of light: half white and half black is half the light, and the mean of the codes says a
fifth. So every pixel is decoded first (`light_of_bytes`, `code^2.2`) and means are taken after that.
Ordinary pictures gain a little by it, white on black a lot: a tenth in white went from 5 to 38 L\*.

- *A strip reads each edge of the picture as one band* (`sampling/edges.rs`). Every column of it is
  reduced to one light, the very edge counting most and falling to nothing 6 % in, and the columns are
  summed along the edge, so an LED's part is one subtraction however many LEDs there are, and a second
  strip on the same frame costs nothing but its subtractions. The sums are `f64`: a dark part beside a
  bright one is the small difference of two large ones.
- *An LED takes its whole pitch*, and at least 5 % of the edge. With a fixed window ten LEDs on a side
  left more than half of it unseen, and a small thing moving along it blinked.
- *A lamp takes its side of the picture*, the near part most: the next decision.
- *What is painted for the LEDs keeps the narrow box* (`SampleWindow::Box`), so a test pattern arrives
  byte for byte, and a strip without a layout the box that is the whole picture. A lamp reads a painted picture
  in a box of 30 % each way (`painted_box`): the light that runs through a test has to pass it, not dawn on it.

**A light judges its side as a whole.** `sampling/soft.rs`. A lamp took a box of 30 % of the picture each way,
every pixel alike, and half of it fell off the screen for one that stands beside it. Such a lamp judged a
spot of 4 % of the picture: a ball that crossed it turned it from blue to brown and back, and it never saw the
sky over a dark foreground. Chosen by the maintainer from pictures of four ways:

- *Most at its place, falling smoothly to nothing* (`bell`, a raised cosine), as far up and down on the glass
  as sideways. There is no edge for a thing to jump over. Measured on eight made-up clips and four of film, the
  largest step a frame asks of a lamp is 0.40 of what it was, the two sides stay 0.77 as far apart, and
  the colour keeps 0.98 of its strength. A cut is followed as fast as before.
- *What the lamp is says how far*, as a share of the picture's width: one colour of a light that shows several
  0.25, a lamp that lights one patch of wall 0.4, a bulb 0.5, a strip of one colour 0.6, a ceiling or hanging
  lamp 0.8 (`reach_of`). The numbers are first guesses. A light that is a wall of zones keeps a part as wide
  as its zones lie apart (`hosted.rs`).
- *What it is* is the user's word in the room map, else the bridge's `metadata.archetype`, else a bulb (`hue.md`).
- *Never by how far a lamp stands from a wall, and never by what is playing or what moves.* It is one way of
  reading for every picture, and no part of it is left out for standing still. Neither is a gap to fill: both
  were decided against.
- *The picture is read once, into 32 by 18 cells*, and every light sums cells, so one lamp more costs next to
  nothing. Every fourth pixel is read, two rows set between each other, from both ends to the middle: a picture
  and the same on its head read alike, which is what the text guard is held to.
- *The scene stage no longer relates the lamps* (`LightTopology::Apart`). What they look at overlaps already, and
  relating them on top made one grey of a warm left and a cool right.

- *A strip round the screen takes a third of its light from deeper in* (`DEEP_SHARE`, `Grid::deepen`). Its edge is
  6 % deep and sees the border of a picture and nothing else. So a band 27 % of the picture's height deep and
  12 % of its width each way along the edge is mixed in, falling to nothing on every side; two thirds stay the
  sharp edge, and left, right, top and bottom still differ. An LED of a strip with few of them looks as far
  along as the next one, so no part of a side is out of sight. What is painted for the LEDs has its edge alone.

- **A strip away from the screen reads as the lamps there do** (`strip_in_room.rs`). On the ceiling, on another wall or
  round a pole each LED has a place in the room, from its strip's run on the room map, and takes the part of the picture
  nearest to that (`room_aware_samples_at`, the lamps' own rule), 0.25 of its width round there: LEDs beside each other
  are the colours of one light. The farther off, the more of the whole picture's light is mixed in, as with a lamp. The
  first LED is where the run starts, and a bent run with a density has its LEDs that far apart, as it is drawn.
  - *Only where the map says it.* The screen has to be placed, and the strip to be drawn as one run with a light of its
    own: which piece of one drawn as several has which LEDs nobody has said.
  - *A strip that is or may be the one behind the screen goes on by its layout* (`is_by_the_screen`): the one the screen
    names; one that only a connect has placed, a straight one without a height, a lock or any word on its density
    (`null` is a word: a hand that moves a strip writes it); any level one without a height within a metre of the
    screen; and one with a height or corners that lies behind the panel, 0.15 m over its edges at the most. The page
    guesses between those (`backlightOf`), and a wrong guess here would take the edges from a strip that is on them.
  - It moves with the map: a strip dragged in the room reads anew in the running mode.

- *A light can be told where to look* (`HueChannelPlacement.lookAt`, `light_area.rs`): a step from its own
  point on the picture, not from the light, and a width in place of its kind's. So a lamp carried across the
  room takes its part of the picture along, and the point is held to the picture when it is read, never in what
  is stored. Without a step it reads as before, to the last bit.
- *Set by hand, that part is the lamp's whole light* (`affinity_of`). One across the room takes three quarters
  and more of its light from the whole picture, so a drag would hardly move it, and what is drawn would not be
  what it shows. Any step that can be read counts as by hand, one of nothing too; `null` is none.
- *What is drawn of it is what it reads* (`features/light-area/`). Where a lamp looks and how much of its light
  that is comes from Rust (`read_light_areas`), so the room's maths has no second copy; the weight round the
  point is written twice and held to one case file, `soft_weight.json`, which the sampler reads as well. A place
  is as bright as the light it gives: its weight against the mean of all, and what every place gives by the whole
  picture's share. That is light, so the veil over the picture is cut by its root of 2.2.

The price, chosen with it: a small light, a tenth of the old box, moves the lamp beside it by about half as
much, and a white panel along the bottom no longer fills the lamp below it.

**Text is not light.** `sampling/text.rs`. With a mean of light a line of subtitles over a dark scene
would lift the lamp below it by 31 L\*; with a mean of codes it was 11. So letters are looked for low
in the frame, away from the sides, and what lies under them counts for nothing: in the lowest quarter for an LED's
own piece of the edge, and from three fifths of the height down for whatever looks at much of the picture.

- *A letter is thin and brighter than what is behind it.* The frame is looked at in cells of two by two
  pixels, on one of 640. What is behind a letter is the picture with everything bright taken off that is
  not seven cells wide both ways (`take_off_thin`: the least of every square, then the most of the squares
  a cell is in). Ink is what has about one and a half times the light of that and more, and is grey, white
  or the yellow of subtitles. There is no level it must have: with a fixed one, code 170, a line that faded
  in lit the lamp by 21 L\* until it got there and then went dark, and grey subtitles were never found. What
  is still seen of a fade is 1.3 L\* for one line and 2.1 for two, and 3 on an LED with the line right
  beside it; in the 480 by 270 a graphics card makes of a 1080p screen, 0.2, 0.6 and 1.4.
- *Every pixel within two of ink belongs to the letter*, because most of a thin one is a half covered pixel.
- *How much of it is no picture goes by how wide it is* (`TextGuard::weigh`). Up to four and a half cells,
  9 pixels of 640, it is a stroke and counts for nothing; from six on it is a lamp, a moon or a panel and
  counts in full, however white, and in between its light grows by even steps for the eye. A yes or no
  there made a ball of 11 pixels that moved along the bottom of the screen switch the LED under it on and
  off with every pixel, 42 L\* a step beyond what the picture did, because its width in cells changed with
  where it stood. So the width is a sum: how much of the light is left after taking off what is thinner
  than five, six and seven cells. A half covered cell counts for half in each, and the sum is the same
  wherever the thing stands, if it is taller than the largest of the squares. One that is not lies across
  the cells both ways, and its corners are taken off twice: a die or a ball of 10 to 26 pixels still
  blinked by up to 21 L\*.
- *What stands alone is measured by its light* (`alone_in`), and the wider of the two answers counts. In a
  square of ten cells with nothing right round it, the longest line, the longest column and the root of
  the whole are sums, and a sum is the same wherever the cells cut it. Something four cells thick has to
  be in it, which the strokes of small letters are not, and an arm that leads out of the square, as from
  the corner of a bold letter, leaves the squares above to say.
- *The rim of a disc belongs to it* (`leave_rims`): no square of seven cells reaches there, and what is
  within two cells of something thick and no brighter is no ink.
- *The guard comes on gradually*, over a twentieth of the picture, from the sides and from its first row.
- *What is longer than 48 pixels is picture*, the margin of a white band with a news line on it, and so is
  what is as bright above or below it with nothing dark between (`reach_from`): the white between the dark
  letters of a page is its paper. Letters of a heading cut by the edge of the screen used to turn it into
  ink for a frame. For that the strip alone reads a line's height more than its own depth.
- *A region with hardly anything beside its letters has the light behind them*: its own colour, no brighter
  than what the darkest quarter of it shows and a quarter more. Large subtitles that fill the strip's whole
  depth leave nothing else, and taking what was left for the picture put the LEDs out over a bright scene.
- *White that covers much and is solid is an area*, thin or not, and counts in full, with a fade between.

- *A light that looks at much of the picture has a rule of its own* (`Letter::from_afar`, `Grid::leave_out_letters`).
  Letters are looked for from three fifths of the height down, and more and more over a tenth of it: where that
  began at the lowest quarter, a thin white thing that sank through the picture went out before a lamp's eyes.
  Whether white is an area is asked for each cell of the small picture with those round it (`area_share`),
  because over all that such a light sees no letters are ever dense. How much of a pixel a letter covers goes
  by the brightest letter of all there, not of the lowest quarter. And where letters stand so close that less than a quarter of the
  cells is beside them, a cell has the light behind them: of a page of small letters only a few reads are
  left, and an LED would flicker with which.

The known price, all of it low in the picture: small grey and white things under 9 pixels count for
nothing, a glint on water or a thin white line of a drawing, and up to 12 for a part. Fine white detail
that covers much can read as letters: dots of two pixels on half of the picture give 1 to 20 L\* instead of
76 where they fall on the cells, by how they are spread, and 76 where they lie across them, so such a
pattern that moves by one pixel a frame jumps between the two; white stripes 8 pixels wide and 8 apart give
19 instead of 71. From three quarters on it is an area. A white band drawn so tightly round black
letters that not two rows of it are free cannot be told from white letters and loses its light. Grain in
a grey ground costs 0.4 L\* while it is a twelfth of the grey or finer (its standard deviation), 0.6 at an
eighth and 2 at more than a fifth. A heading that scrolls past the edge can still move an LED by 23 L\* in
one frame before the smoothing, where the page itself moves it by 6. A thing thinner than a stroke that
grows past 48 pixels in length becomes light at once.

**Strip geometry is one answer, pinned on both sides.** Where each LED sits in strip order
(`build_led_sequence` / `buildLedSequence`) and where it samples (`led_to_screen_pos`, and
`stripShape` within half a pitch) are held to one fixture,
`src/features/calibration/model/__tests__/ledScreenGeometry.golden.json`, read by `cargo test` through
`include_str!` and by vitest. Rust is the authority — it decides what the LEDs show — and the fixture is
regenerated from it by the ignored `write_led_screen_geometry_golden` test. Each edge's pitches spread end to
end, and the bottom counts the stand gap (`bottomMissing`) among them (`StripShape`): its LEDs sit either
side of the gap where LED Setup draws them, the right-hand run `floor(bottom / 2)` long, so each samples
the screen above where it really is. Spreading them over the whole edge instead, as the sampler once did,
put the LEDs beside the stand under screen several pitches away. A
one-LED edge samples the middle of its edge, where LED Setup draws it: its lone LED stands for the whole
edge, and it used to take the edge's start corner, which is a colour from a neighbouring edge's end. A
strip with no layout on record takes one
colour for all its LEDs (`device-output.md`), so it samples the whole picture inside any black bars (`WHOLE_FRAME_SAMPLE_WINDOW`
via `sample_window_for`: a box that reaches the whole content rectangle from the LED's place). It once
took the top-left corner, so a red corner tile lit a strip whose screen was blue. With neither a layout
nor a strip output (Hue alone) there is no strip at all (`strip_for_worker`): the fallback LED there was
sampled every frame for nothing and stood in an effect's bounds as a light that does not exist.

**Smoothing is time-based.** `lighting_mode/smoothing.rs`. A step closes `1 − exp(−dt/τ)` of the
gap to the target, `dt` being the time since the previous step, so a preset gives the same answer
at 20, 25 or 60 output steps a second and whatever sinks are on — the per-iteration EWMA it
replaces moved a strip-on session several times faster than a Hue-only one. The pipeline advances
the smoothers to the moment a new frame is analysed *before* switching targets, so what the lights
show at any instant depends on when frames arrived and not on when output steps happened to run.
`LightingSmoothingPreset` (`src/shared/contracts/lighting.ts`) still maps three names to three
alpha values. The alpha is read as the coefficient of the per-frame filter on the reference cadence,
the ~25 Hz Hue-only loop the presets and the scene stage were tuned on
(`SMOOTHING_REFERENCE_INTERVAL`, 40 ms), and turned into `τ = 40 ms · (1 − a)/a`: that per-frame
filter trails a steady ramp by exactly that. It is the mean delay that is kept, not the shape: the
old filter jumped by `a` the moment a frame came in, the new one starts from that moment and glides.

- *A preset has two ends* (`Pace::of_preset`). A picture that stands gets the τ of 30 % of its
  coefficient, a cut the τ of the whole one, and what lies between is spaced evenly in ratio: Subtle 849
  to 213 ms, Moderate 341 to 70, Intense 182 to 25.
- *Each light has its own speed.* The scene stage says how much of a cut the whole picture is, and a
  light more than 0.04 from its target (Oklab, `NEAR` to `FAR`) takes its own hurry where that is more.
  One speed for all of them was the picture's, and a flash on 2 % of the screen is no change of the
  picture: the LEDs beside it took 765 ms. A hurry goes slowly (`HURRY_KEPT`), so a light does not crawl
  the last part of a way it has run. Compression noise stays under the 0.04 and gets the slow time.
- *No strip is moved faster than it is served* (`Pace::for_sends_every`): τ is at least the time between two
  of its sends. A light quicker than that is there with every send, and each is a step. On a USB strip of
  164 LEDs, 45 ms, it holds back only Intense at a cut. Hue's own sender eases between its targets and is
  left alone.
- *The state is Oklab*, lightness and two axes of colour. A filter on each channel of the code made
  every change of colour slower than one of lightness, and a cut to dark much slower than one to bright.
  Lightness goes evenly where the code ran ahead at a cut to bright, so the fast end is 0.94 of the
  preset's τ (`CUT_SHARE`): that cut must not take longer than it did.
- *Nothing is rounded before the output.* The state is `f32`; the `u8` state before it rounded every
  step and at the slow end parked a strip a few levels short of the target for good. The sampler, the
  scene stage and the effects hand on what they have with its fraction: three roundings on the way used
  to add up to a code or more, always downwards at the sampler, which in the dark is a visible step.
- *A light close enough to its target is put on it* (`ARRIVED`): an exponential never arrives, and only
  a light that has arrived lets the pipeline say `at_rest` — the same light at every step until a frame
  or a setting changes — so that the loop may stop looking. An effect is never at rest.

**A strip is given its light ahead by one packet.** `TimeSmoother::leading`. A strip shows a packet until
the next one, and on a 164-LED strip that is 45 ms; the packet that left with a new frame carried a
hundredth of it, because the smoothers had only just been aimed. So each strip gets the colour its
lights *will* have when it is served next, `state + k · (target − state)` with `k` what its speed is worth
in one send interval. It trails a cut by one packet less: 164 LEDs, frames every 50 ms, half and nine
tenths of it after 93 and 166 ms on Moderate instead of 127 and 211.

- Only what goes out is ahead. The state and its targets are as they were, so the time constants, the
  scene stage and the promise that the output rate changes nothing are untouched. Taking up a new target
  before the step, one line, would have bought the same and broken that promise: a frame would have been
  credited with the time since the last *step*.
- `k` is at most 1, so a cut is never overshot, nor a second one that turns the light back halfway. On its target a light has nothing ahead of it: a still picture has the
  bytes it had, and an effect and a painted frame, which are not smoothed, too.
- An eighth of a picture's noise passes at once where the smoothing took all of it. On the wire that is
  0.04 L\* from packet to packet instead of 0.02, and 0.034 byte changes per LED and second instead of
  0.006, still inside what the clips allow.
- A slow and a fast strip on one wall come closer: 2.1 L\* apart instead of 3.3 on a moving picture, the
  cable's time included. Hue eases between its targets in
  its own sender and gets no lead until that has been measured.

**A screen that shows its picture late gets lights that wait for it.** `frame_pipeline/delay.rs`. The
delay (0 to 300 ms, live) sits between the analysis and the smoothers: what a frame asks of every light
waits in a line until `captured_at` plus the delay, with the hurry of its cut beside it, or the lights
would speed up before the cut is there. When one becomes due the smoothers are moved to that moment first
and aimed then, so the lights show exactly what they would have shown, that much later, however often the
outputs are stepped. The loop asks for the next one that is due (`next_due`) and ends its wait for it. A
frame analysed again, for a slider or a moved room map, takes the place of what was waiting of it: one
more in the line instead would push a frame out. Targets are held and not frames, 58 kB against 11 MB.
At 0 nothing goes through the line. A test pattern and the latency scene ignore it, or the number it
measures would mean something else.

**One colour pipeline.** `EncoderPlan` in `led_output/correction.rs` holds every correction an output
applies — saturation, gamma, white point, colour order — built once per sink or worker, and once for all
of them when the correction moves. It takes the smoother's Oklab and gives light: 0 to 1, linear,
`code^2.2`, in `f32`. The strips' `OutputStage`, the Hue channels, the overlay and Solid all go
through it; `apply_color_correction_rgb` is a one-off wrapper. The order is the same for every output:
sample → scene stage → Oklab → time-based smoothing → saturation → light → dark areas → gamma → white
point and tint → brightness → wire. Two rules hold throughout: *light is mixed as light, and how different
two lights look is a distance in Oklab* (`led_output/correction/oklab.rs`).

- *Saturation is one factor*, the mode's times the device's, applied by each output after the smoother.
  It scales Oklab chroma at the lightness and hue the colour has (`light_of_oklab`), which costs nothing
  while the state is Oklab: only a colour that would leave the gamut is worked on. It used to be a mix
  with BT.601 grey on the codes, clamped per channel, once for each of the two: at 1.5 that moved hue by
  three to four degrees and lightness by four hundredths, and vivid colours turned towards whichever
  channel still had room. A colour that cannot go further stops at the edge of what the LEDs can show.
- *Gamma is the difference to the picture's 2.2*, so at 2.2 there is nothing to do, and the bytes of
  the table that always shipped come out. The curve is read by the root of the light; by the light
  itself, a gamma under 2.2 is too steep for a table at the dark end.
- *White point after gamma, as `kelvin^gamma`.* Kelvin multiplies the signal, `(v·m)^g = v^g · m^g`, so
  this is what it always was, for every gamma. Applied to the light before the gamma it would shift
  with it.
- *Tint is the white point across the Kelvin line*, from green to magenta, which no temperature reaches.
  It is taken off the light after the gamma, so it means the same at every gamma, and white point and tint
  are one factor whose largest channel stays full.
- *Dark areas* (`fade_dark`) fade light to off below a share of the signal, so the noise of a compressed
  film lights nothing and a lamp that cannot go as low as a black scene goes out. The level is the
  brightest channel's: measured by luminance, a night sky went out at three times the level of a grey. It
  fades from half as much again as the threshold to half of it, at the hue the colour has. The default is
  4 %, code 10. On a strip at gamma 2.2 it turns off nothing its bytes could show before the rounding
  below; one with a lower gamma loses the faint light it gave such codes, and Hue its last glow. 0 turns
  nothing off. Whoever never set it has the default, also with other corrections saved. What was drawn and not measured — an effect, a test, Solid — keeps its dark colours
  (`EncoderPlan::for_drawn`).
- *A slider is judged on the lights, so they follow it.* While one of the colour sliders moves, its value
  goes out as a retune (`ColorCorrectionRow`, one in flight and the newest waiting) and the running outputs take
  it over with their next step; only what it comes to rest on is saved, and the save restarts nothing.

**One rounding, at the end.** `led_output/output_stage.rs` corrects and `crates/lights/src/rounding.rs`
rounds, there because every light of the driver crate is rounded by it too. It is generic over the light it
gets, so the compiler builds both as one loop over eight LEDs. A strip's byte is linear in light and the eye
is not: 8 bits leave five levels between black and code 40, and rounding each channel by itself makes
near-black grey green. Everything up to the byte is floating point, and the byte is decided once, in
`OutputStage`, from three rules:

- *Eight neighbours share a fraction.* Each LED rounds up at its own place in the step (`SHARES`), the
  same for its three channels, so the wall they light has eight levels between two bytes. The pattern
  stands still: at 23 to 60 sends a second a light that took turns would blink at 6 to 15 Hz, where the
  eye is most sensitive. The way back is a share of one half for every LED.
- *Under two steps a colour is one decision* (`ONE_DECISION`). The brightest channel says whether the
  LED is lit, those at least half as bright follow in proportion. With the shared fraction alone,
  (0.84, 1.05, 0.84) lit one LED in eight green. A channel under half goes on by itself, or a warm brown
  is pulled to red.
- *A byte is held against noise* (`HOLD`, a twentieth of a step). It has to stay under the smallest
  share, a sixteenth: at 0.15 the LED with the largest share kept its last step for good after the
  picture went black.

Brightness comes before the rounding for WLED and Adalight, which the host dims; dimming a byte already
rounded lost most of a dark scene. A LumaSync v1 frame carries its brightness and the device applies it
(`serial-protocol.md`), so its pixels are rounded at full brightness and its brightness byte is what it
was. An SK6812's white LED takes over the shared light before the rounding: as much as red, green and blue have
in common for a neutral one, and for a warm or a cool one as much of its own colour as the light holds
(`take_white`), so white on a warm strip is its warm white with the green and blue that it lacks. The two
colours are those of the temperatures such strips are sold at, not measured ones.

What we draw is not measured, and arrives as drawn: `Rounding::Drawn` is each byte to its nearest, no
shared fraction, no hold. Solid, black, the LED test and the latency scene use it, so a held Solid
frame equals the first and a test pattern shows its exact bytes. A strip of one LED has nobody to
share with (`Rounding::Alone`). Hue takes the light as it is on its 16-bit wire. A page draws the
light before the rounding, which is what the wall shows.

**Effects are drawn at each light, not on a screen, and are a mode of their own.** The first effects
drew a screen-space frame and let the strip and Hue sample it. On Hue that failed visibly: each
channel averages a box 30% of the frame wide, a rainbow drawn around the centre averaged to grey, and
a two-channel area showed two slow blobs. So the Effect mode's engine (`lighting_mode/effects/`)
colours every light where it is. The pipeline's effect stage replaces the analysis for an effect —
no sampling, no scene stage, no border crop — and writes every stage's smoothing targets
straight from what it drew; `sample` takes nothing from the tick frame the effect's source
(`effect_source.rs`) hands the worker so its pacing and loop run unchanged.

- *Lights.* Every strip LED and Hue channel is an emitter in the room map's cube (`[-1, 1]`, y the
  depth with +1 the TV wall): strip LEDs on the screen's rectangle — the room map's TV anchor when
  there is one, a virtual screen on the TV wall when not — zones that read a point of the picture at
  that point of the same rectangle, and Hue channels where the room map or
  the bridge puts them (`Places`). Each has an order `u` along its output (Hue: its rank around the screen,
  evenly spaced, so a travelling effect hops lamp to lamp without a dark gap) and a seed, counted on from
  light to light so that no two flicker in step. Nothing
  derives a sampling region from a light's distance to a surface.
- *One field.* Extents (`Bounds`) are taken over every light the effect is given, so one wave crosses the
  strips and the room's lamps once. The price: a light looks different as soon as another is lit beside
  it. A strip along the bottom alone shows the middle of a wave that rises, and with a strip up the
  sides it becomes that wave's low end. A field of its own for each light would fit lights in different rooms. The engine draws every
  strip it is given; the mode still gives it one (`planned_extras`).
- *A few lamps are never all dark.* An effect drawn for many lights went fully dark for seconds on a
  two-bulb area: a scanner's head in the gap between the lamps, a chase whose gaps lined up for
  both, a twinkle round where neither lit, a sunrise's first minutes. A set of at most eight whole
  lamps (`is_sparse`: every channel its own light) gets its own rules. The scanner walks the lamps'
  order and a chase makes the lamps its slots, so they take turns. The floor itself is held where
  it counts — on the smoothed, corrected Hue output (`hold_hue_floor`), not only in the engine: a
  floor set in the engine's light reached the wire about a fifth short (sRGB out, the correction's
  gamma 2.2 back in), and a smoother handing over between two lamps dipped under it. When even the
  brightest lamp would show under 2 % on the wire (after brightness), every lamp is raised by one
  factor, so the frame keeps its shape and nothing jumps when another lamp becomes the brightest;
  the engine seeds an all-black frame with the palette's colours. Hue's own dimming floor is
  0.2–5 % by model and the entertainment stream documents nothing below it, so 2 % of the peak
  channel is a working floor, not a measured one, and a deep colour shows dimmer than a pale one at
  it. A strip and a Hue gradient light (its segments share one light, so it is a strip of its own)
  keep the native look, as does an area of nine or more lamps. Brightness 0 is off and stays off.
  The pipeline holds only Hue's stage to the floor, because Hue's is the only one it corrects. The first
  single bulb whose colours are corrected elsewhere has to be held to `wire_floor` there.
- *Patterns and palettes.* A pattern (`patterns.rs`) gives each light a palette position and a
  perceptual level; the level is applied in linear light. Palettes blend in OKLCh — lightness and
  chroma move evenly and the hue takes the short way — because a straight OKLab line between distant
  hues cuts through grey. A palette that does not wrap plays there and back under a moving pattern,
  so nothing jumps from the last stop to the first. Effects and palettes are listed once, in
  `src/shared/contracts/effectCatalogue.json`, which the frontend imports and Rust reads.
- *Time.* Loops accumulate (`loops += dt × rate(speed)`), so a speed change never jumps; sunrise
  counts real seconds and natural light reads the local time. The clock lives on the runtime owner
  (`effect_clock`), so a worker rebuild carries the effect on; the payload is re-read every step, so
  a retune changes it in place. Stochastic patterns use seeded smooth noise per light.
- *Smoothing.* Hue gets its own short smoothing under an effect (τ ≈ 200 ms) because the bridge does
  not blend between 50 ms updates; the strip gets none, the patterns being continuous.
- *Cost.* Measured in release: 3–19 µs median per step for 164
  or 300 LEDs plus six Hue channels, inside the 40–74 µs of the Ambilight path.

Nothing is captured, so no screen-recording permission is asked for and none of the capture notices
can fire; the worker is told it is drawn (`WorkerPacing::drawn`) and paced at the output rate, while
it is still reported live. It is its own `LightingModeKind` rather than an Ambilight source,
or the capture preflight, the retune fast path and the tray check would all have taken an effect for
Ambilight. The payload reads one field at a time: an unknown kind is Off, an unknown effect the wave,
an unknown palette or direction the effect's default, so a mode saved by a newer build still reads.

**Test patterns are synthetic frames, not a window that capture then sees.** The LED test renders
its pattern straight into a `CapturedFrame` (`test_pattern.rs`, `SyntheticFrameSource`) with capture
off. That gives the strip exact bytes — the scene stage and the black-border crop are bypassed —
needs no screen-recording permission, and runs the same pipeline rather than a fork of it. The
original concept drew a full-screen animation for capture to sample, which needs the app's own
windows excluded from capture on every platform (`SCContentFilter`, `SetWindowDisplayAffinity`).
The cost is that a test says nothing about capture or its latency. "Test picture" and the flash of "Try" (`ui-and-shell.md`, "Set on the screen") are that
original concept, built now that the exclusion exists: a full-screen window capture sees, through
the whole pipeline and the user's own settings — black-border crop and scene stage included — with
the app's other windows kept out (`capture-source.md`). They are kept out of the capture-rate history:
what they measure is a test, not the user's screen.

### Scene-adaptive stage

`src-tauri/src/commands/ambilight_scene.rs`. One sink-agnostic step between the region samplers and
the per-sink smoothers, driven by the maintainer's side-by-side against Hue Sync: sampling every
light on its own reads as many independent samples rather than one lit room, while a fixed
smoothing constant is either too sluggish on a cut or too jittery on a still shot. Every reference
implementation we read (Hyperion.ng, Prismatik, Luciferin) has exactly two positions — every light
independent, or every light identical — and the middle ground had to be built. The stage does four
things, in this order, per frame:

1. **One subsampled pass over the frame** (a `scan_step` apart, inside the black-border insets) yields the
   frame mean and how the light of each channel is spread over 64 levels. The *change* signal is how far
   that light has to be moved along the scale to get from the last frame's spread to this one's
   (`moved`, the largest of the three channels). It counts how far, and not where: 16 to 50 is a cut, one
   code more everywhere is nothing, and a slow pan is little. The measure before it compared 4 coarse
   levels a channel one by one, so everything under code 64 was one level and a cut between two dark
   scenes read as no change: over a second to reach the lights.
2. **Coherence** is an edge-preserving (bilateral) filter over the *chain of lights* — neighbours by strip
   order for a USB strip, by position for a wall of zones. Hue lamps are not related: what they look at overlaps. Two lights blend in proportion to how close they are
   *and* how similar their colours are, so a uniform sky wraps around a corner but a sky-over-grass
   boundary stays a step. "Similar" is a distance in Oklab (`difference_sq`): in luminance, as it was, 20
   beside 60 is a twenty-sixth of the scale, so every edge in a dark picture was averaged away. One unit
   is what it was at mid-bright levels, where the look was tuned. The scale of "similar" is set **per
   frame** from the median difference between adjacent lights: only what is unusual *in this frame*
   survives as an edge. Chroma is related over a wider neighbourhood than luminance, because chromatic
   contrast sensitivity is low-pass and luminance sensitivity is not — smoothing hue across neighbours is
   nearly free perceptually, smoothing brightness the same way flattens visible structure.
3. **Ambience blend.** The stage keeps a slow memory of the room's ambience colour and mixes a
   little of it into every light. How much depends on two things: *what the frame is* (a flat frame
   leans more, since nothing is lost; a structured one keeps its region colours) and *where the
   light is* — `screen_affinity`, `1.0` for a strip LED on the screen edge and lower for a Hue
   channel placed away from the TV wall. A bulb behind the viewer therefore shows mostly the room's
   colour with a hint of its side of the screen, instead of a hard sample of the bottom of the
   frame; that is the "defensible colour for a light with no screen region" the product bar asks
   for. For Hue it is measured in metres from the screen, the TV of the room map or the one a room
   without a TV is taken to have, through the same per-light `f32` (`room-map.md`).

   The ambience colour is the frame's chroma-weighted mean held at the plain mean's luminance: in the same
   stride-8 pass each sample counts `1 + 2·(max − min)/255`, the weighted mean gives the hue, and it is
   rescaled to the plain mean's Y, capped so no channel leaves the gamut. A plain mean went grey wherever
   neutral areas diluted the frame's colour — a fifth of the screen in red over grey averaged to a pale
   pink — and that colour is most of what a light far from the screen shows. Keeping the plain luminance
   stops one saturated element from setting the room's brightness, and a uniform frame comes out as its
   plain mean exactly. The memory follows the lights four times slower in a picture at rest and twice as
   fast at a cut, and as far as a frame is a cut the lights lean towards its own colour instead
   (`ambience_now`): remembered at one slow rate, the last scene stood in every light for seconds, and
   after a cut to black the whole strip still glowed two seconds later. A screen that stands still sends
   no frame, so a second's fade to black used to leave a lamp behind the viewer at 13 % of full light
   until the picture changed. After 100 ms without one the last frame is looked at again every 40 ms
   (`next_still_look`), with nothing sampled, until the memory is there: from what the lights lean towards
   at that moment, so that none turns back, and at the speed of a cut. It is one continuous method for
   every frame and every light, never a choice between methods; hue cancellation (teal and orange, red and
   blue) is not something any weighted mean undoes, and is not attempted. The extra work is a max/min and
   three multiply-adds per sample inside the pass that already computes the plain mean.
4. **Speed as a continuous function of change.** The change signal is run through an envelope with
   instant attack and slow release, and that gives a hurry from 0, a picture at rest, to 1, a cut. A hard
   cut takes every sink to the preset's speed for a few frames and the lights follow decisively; a
   still or slowly drifting scene steers gently. There is deliberately **no cut detector and no state
   reset** — nothing is declared, the filter simply moves as fast as the content did, so a pan or an
   explosion speeds the lights up for a moment without ever producing a discontinuity. The strip's
   and Hue's smoothers read the same hurry, and a single light may be faster ("Smoothing is
   time-based").

Cost, measured on a 640×360 frame and 200 LEDs: about 28
µs per frame in release — three orders of magnitude under the frame budget. Each pair of neighbours is
worked out once for both. A strip's LEDs are related to five on either side, so a strip's cost goes with its
length. Up to 32 zones at points are each related to every other. In a
larger set (`LightTopology::at`) each is related to the eight nearest to it, and the usual gap between two
counts as one light of a strip. All pairs of a wall of 600 zones are 180,000 a picture, and every strip and
Hue would wait for them (the numbers are in
[`capture-and-pipeline.md`](capture-and-pipeline.md), "Measuring the frame budget"); a neighbourhood that is
a share of the whole screen also washes the colours of a row of a hundred zones into each other. Nothing the
app drives has that many yet, so how it looks on a real wall is still to be seen. Every threshold in the module is a tuning constant expressed in Oklab, not a
derived one; no published number exists for how far apart two adjacent lights may be before a wall stops
reading as one surface, and the module header says so.

Two things stay outside the stage: **synthetic test frames** bypass it (a test pattern must reach
the strip exactly as painted), and **`LUMASYNC_AMBILIGHT_LEGACY=1`** in the environment at worker
start bypasses it for a live session — a development A/B switch for bisecting a report, not a
setting, and it is read once when the worker starts.

### Judging the picture

Made-up clips were played through the real pipeline and the real encoder on a clock of their own: grey fades
and near-neutral tones in the dark, cuts, a flash in a corner, pans, a still picture under compression noise,
hard edges, areas part white, a film with subtitles. The bytes were read back as light (L\*, Oklab). The checks
themselves were taken out on 2026-12-27; the numbers stay as what a change is weighed against.

What the clips read before that work and since, 164 LEDs, Moderate, 30 frames a second:

| Clip | Reads | Has to arrive at |
|---|---|---|
| Grey fade, codes 0 to 40: levels on the wall, largest step | 5, 3.5 L\*, now 34, 0.44 | 30, 0.8 |
| Near-neutral dark colours: single LEDs with a channel missing | 5.7 %, now 0.1 % | 0.5 % |
| Same at 30 % brightness: error in lightness (Oklab) | 0.048, now 0.005 | 0.015 |
| Dark blue, red, purple, brown: least light kept, mean hue shift | 62 %, 2.8°, now 91 %, 0.7° | 90 %, 2° |
| Cut, 16 to 50 and 120 to 16: nine tenths of the way | 1,130 and 960 ms, now 280, 140 | 400 |
| Cut, 16 to 200 | 165 ms, now 170 | 200 |
| Flash on 2 % of the screen | 760 ms, then 235, now 250 | 300 |
| Pan at 200 and 800 px/s: behind the picture | 275, 154 ms, now 209, 77 | 240, 100 |
| Whole picture flickering between 124 and 132 (3.21 L\* on the screen): step from frame to frame | 0.11 L\* | |
| Still noisy grey 60: step from frame to frame, byte changes per LED and second | 0.07 L\*, 0.74, now 0.02, 0.003 | 0.05, 0.05 |
| Hard edge 20 / 60 and 180 / 240: contrast left. A third of a strip looks past it since it reads deeper in | 41 %, 75 %, then 75 %, 74 %, now 61 %, 64 % | 60 %, 62 to 80 % |
| Area part white, at the top and the sides, and along the bottom from 75 % white on: light off by | 0.28, now 0.002 | 0.01 |
| Small thing moving along a side of 10 LEDs: variation | 0.77, now 0.07 | 0.2 |
| Saturation 0.5 to 2: lightness off by, hue shift | 0.039, 3.5°, now 0.000, 0.0° | 0.002, 0.5° |
| Two subtitle lines in the bar: rows the crop moves | 32, now 0 | 0 |
| Subtitle over a dark picture: the lamp below, one and two lines | +11, +17 L\*, now 0, 0 | +1, +5 |
| One line fading in and out, white, yellow or grey: the most the lamp is lifted | +21 L\*, now 1.3 | |
| Grey 172 with a fine grain, or large subtitles over grey 120: LEDs below off by | 70, 15 L\*, now 0.4, 0.0 | |
| Page of small letters scrolling on a 1440p screen, made small as the capture does, at the top: step from frame to frame | 6.0 L\*, now 2.4 | 4.2 |
| The same page at the bottom, where the letters count for nothing but now and then a row of them reads as light | 6.6 L\*, now 5.1 | 4.2 |
| White page scrolling past the bottom, letters 21, 42 and 84 pixels high: the same | 1.4, 2.7, 13.0 L\*, now 1.2, 2.3, 2.7 | 4.2 |
| White thing 6 to 18 pixels wide moving along the bottom: largest step beyond the picture's own | 42 L\*, 50 in the card's picture, now 1.1, 0.8 | |
| Square or disc 8 to 26 pixels wide, free of the edge, moving sideways or up: the same | 21 L\*, 18 in the card's picture, now 1.3, 0.1 | |
| Small bright ball crossing the picture past a lamp: largest step asked of the lamp, and the most it leaves the scene's own colour, black beside white being 100 | 1.1, 7.0 | |
| Two halves, warm and cool: how far the two lamps are apart, of how far the halves are | 79 % | |
| White panel along the lowest 15 %, the lamp below it. A lamp looks at three times as much since it judges its side | 97 L\*, now 64 | |
| Two seconds after a second's fade to black, the screen still since: a lamp behind the viewer | 13 % of full light, now 0 | 0 |
| Two seconds after a cut to black, or to white: LEDs not there | all, now none | none |
