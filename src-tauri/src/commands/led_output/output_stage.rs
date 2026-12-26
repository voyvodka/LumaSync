//! From light in floating point to what one output takes: the last colour steps, and the one rounding,
//! which the driver crate does for every light.
//! Why it rounds as it does: docs/architecture/picture-quality.md, "One rounding, at the end".

pub(crate) use lights::rounding::Rounding;
use lights::rounding::{Rounded, LANES, NEUTRAL};

use super::correction::oklab::Oklab;
use super::correction::{scale_brightness, EncoderPlan};

/// What a strip nobody has counted may draw, all its LEDs together: the port of a computer gives 500 mA.
const UNCOUNTED_MA: f32 = 400.0;
/// One colour of one LED at full, as `powerEstimate.ts` counts it.
const CHANNEL_MA: f32 = 20.0;
/// What a rounding may add to an LED, so that the bytes stay under the limit and not only the light.
const ROUNDS_UP: f32 = 0.4;

/// How bright white may be on `leds` LEDs that nobody has counted, in whole steps of the wire. Never none: a
/// strip that is asked to blink blinks, over the limit from 1700 LEDs on.
pub fn white_of_uncounted(leds: u16) -> f32 {
    let steps = UNCOUNTED_MA / (3.0 * CHANNEL_MA) * 255.0 / f32::from(leds.max(1));
    steps.floor().clamp(1.0, 255.0) / 255.0
}

/// One output's last stage: its correction, and the bytes it was sent last.
pub(crate) struct OutputStage {
    plan: EncoderPlan,
    rounding: Rounding,
    /// Its pixels have a white LED, which takes over what red, green and blue have in common.
    white_led: bool,
    /// It takes one colour, for this many LEDs.
    uncounted: Option<usize>,
    /// Red, green, blue and white in that order; the wire's order is the encoder's.
    rounded: Rounded,
}

impl OutputStage {
    pub(crate) fn new(plan: EncoderPlan, rounding: Rounding, white_led: bool) -> Self {
        Self {
            plan,
            rounding,
            white_led,
            uncounted: None,
            rounded: Rounded::default(),
        }
    }

    pub(crate) fn plan(&self) -> &EncoderPlan {
        &self.plan
    }

    pub(crate) fn plan_mut(&mut self) -> &mut EncoderPlan {
        &mut self.plan
    }

    pub(crate) fn set_rounding(&mut self, rounding: Rounding) {
        self.rounding = rounding;
    }

    /// `Some`: nobody has said how many LEDs it has. Its first colour goes to so many, under `UNCOUNTED_MA`.
    pub(crate) fn set_uncounted(&mut self, leds: Option<usize>) {
        self.uncounted = leds;
    }

    pub(crate) fn is_uncounted(&self) -> bool {
        self.uncounted.is_some()
    }

    /// How many LEDs a frame of so many colours lights.
    pub(crate) fn lights(&self, colours: usize) -> usize {
        self.uncounted.unwrap_or(colours)
    }

    /// The limit is on the light and not on what brightness leaves of it: the slider would do nothing above
    /// a few per cent.
    fn render_uncounted(&mut self, light: [f32; 3], leds: usize, brightness: f32) -> &[[u8; 4]] {
        let steps = light.map(|v| v * 255.0);
        let limit = UNCOUNTED_MA / CHANNEL_MA * 255.0 / leds.max(1) as f32 - ROUNDS_UP;
        let kept = brightness * limit / steps.iter().sum::<f32>().max(limit);
        let steps = steps.map(|v| [v * kept; LANES]);
        let white = self.white();
        self.rounded
            .settle(&vec![(); leds], Rounding::Shared, white, |_| steps, |_| {});
        self.rounded.bytes()
    }

    /// The bytes that show `colours` at this brightness; `saturation` is the mode's.
    pub(crate) fn render(
        &mut self,
        colours: &[Oklab],
        saturation: f32,
        brightness: f32,
    ) -> &[[u8; 4]] {
        if let (Some(leds), Some(&colour)) = (self.uncounted, colours.first()) {
            let light = self.plan.light(colour, saturation);
            return self.render_uncounted(light, leds, brightness);
        }
        let (plan, white) = (&self.plan, self.white());
        if self.rounding == Rounding::Drawn {
            let lights = colours.iter().map(|&c| plan.light(c, saturation));
            let lights = lights.map(|light| scale_brightness(light, brightness));
            self.rounded.draw(lights, white);
        } else {
            let scale = brightness * 255.0;
            let steps = |colours: &[Oklab]| {
                let mut lanes = [[0.0; LANES]; 3];
                for (i, Oklab(colour)) in colours.iter().enumerate() {
                    for c in 0..3 {
                        lanes[c][i] = colour[c];
                    }
                }
                let light = plan.lanes(&lanes, saturation);
                light.map(|channel| channel.map(|v| v * scale))
            };
            self.rounded
                .settle(colours, self.rounding, white, steps, |_| {});
        }
        self.rounded.bytes()
    }

    /// The bytes of a picture given in codes, each to its nearest.
    pub(crate) fn render_drawn(&mut self, codes: &[[u8; 3]], brightness: f32) -> &[[u8; 4]] {
        if let (Some(leds), Some(code)) = (self.uncounted, codes.first()) {
            let light = self.plan.correct_precise(code.map(f32::from));
            return self.render_uncounted(light, leds, brightness);
        }
        let (plan, white) = (&self.plan, self.white());
        let lights = codes.iter().map(|rgb| {
            let light = plan.correct_precise(rgb.map(f32::from));
            scale_brightness(light, brightness)
        });
        self.rounded.draw(lights, white);
        self.rounded.bytes()
    }

    /// The bytes of light that is worked out already, each to its nearest: `render_drawn` past its correction.
    pub(crate) fn render_lights(&mut self, lights: &[[f32; 3]], brightness: f32) -> &[[u8; 4]] {
        let white = self.white();
        let lights = lights
            .iter()
            .map(|&light| scale_brightness(light, brightness));
        self.rounded.draw(lights, white);
        self.rounded.bytes()
    }

    /// The light its white LED makes at full.
    fn white(&self) -> Option<[f32; 3]> {
        self.white_led
            .then(|| self.plan.white_led().unwrap_or(NEUTRAL))
    }
}

#[cfg(test)]
mod tests {
    use super::super::correction::ColorCorrectionConfig;
    use super::*;

    /// The light as it is, down to the darkest.
    fn stage(rounding: Rounding) -> OutputStage {
        let plan = EncoderPlan::new(&ColorCorrectionConfig {
            dark_threshold: 0.0,
            ..ColorCorrectionConfig::default()
        });
        OutputStage::new(plan, rounding, false)
    }

    fn rgb(bytes: &[[u8; 4]]) -> Vec<[u8; 3]> {
        bytes.iter().map(|&[r, g, b, _]| [r, g, b]).collect()
    }

    fn grey(light: f32) -> Oklab {
        Oklab::of_light([light; 3])
    }

    /// By the bytes that go out, whatever the colour, the length and the chip.
    #[test]
    fn a_strip_nobody_counted_draws_no_more_than_a_port_gives_and_is_never_dark() {
        let codes = [0, 1, 24, 90, 170, 255];
        let colours = codes.iter().flat_map(|r| {
            let green = codes.iter().map(move |g| [*r, *g]);
            green.flat_map(|[r, g]| codes.iter().map(move |b| [r, g, *b]))
        });
        for colour in colours {
            for (leds, white_led) in [
                (8, false),
                (60, false),
                (300, false),
                (300, true),
                (4096, false),
            ] {
                for brightness in [1.0, 0.4] {
                    let plan = EncoderPlan::new(&ColorCorrectionConfig::default());
                    let mut stage = OutputStage::new(plan, Rounding::Drawn, white_led);
                    stage.set_uncounted(Some(leds));
                    let sent = stage.render_drawn(&[colour], brightness).to_vec();
                    assert_eq!(sent.len(), leds);
                    let steps: u32 = sent.iter().flatten().map(|byte| u32::from(*byte)).sum();
                    let ma = steps as f32 * CHANNEL_MA / 255.0;
                    let what = format!("{colour:?} {leds} {white_led} {brightness}: {ma} mA");
                    assert!(ma <= UNCOUNTED_MA, "{what}");
                    let brightest = colour.into_iter().max().unwrap();
                    assert!(brightest < 24 || steps > 0, "{what}");
                    assert!(brightest > 0 || steps == 0, "{what}");
                    // A white LED makes the light of three with the current of one.
                    let is_plain = !white_led && (60..=300).contains(&leds);
                    if is_plain && brightest == 255 && brightness == 1.0 {
                        assert!(ma > 0.8 * UNCOUNTED_MA, "{what}");
                    }
                }
            }
        }
    }

    /// The hold against noise lets go at both ends, for every one of the eight and at any brightness.
    #[test]
    fn a_ramp_ends_at_nothing_and_at_full() {
        for (rounding, brightness) in [
            (Rounding::Shared, 1.0f32),
            (Rounding::Shared, 0.3),
            (Rounding::Shared, 0.1),
            (Rounding::Alone, 1.0),
        ] {
            let white = rgb(stage(rounding).render(&[grey(1.0); 8], 1.0, brightness));
            let mut stage = stage(rounding);
            let mut ramp = |from: f32, to: f32| {
                for n in 0..=200 {
                    let level = from + (to - from) * n as f32 / 200.0;
                    stage.render(&[grey(level); 8], 1.0, brightness);
                }
                rgb(stage.render(&[grey(to); 8], 1.0, brightness))
            };
            assert_eq!(ramp(0.0, 1.0), white, "{rounding:?} at {brightness}");
            assert_eq!(ramp(1.0, 0.0), [[0; 3]; 8], "{rounding:?} at {brightness}");
        }
    }
}
