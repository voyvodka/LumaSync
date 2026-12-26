//! From light in floating point to what one output takes: the last colour steps, and the one rounding,
//! which the driver crate does for every light.
//! Why it rounds as it does: docs/architecture/picture-quality.md, "One rounding, at the end".

pub(crate) use lights::rounding::Rounding;
#[cfg(test)]
use lights::rounding::SHARES;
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
    use super::super::correction::{light_of_code, ColorCorrectionConfig};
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

    /// The colour whose light is this many steps of the wire.
    fn steps(steps: [f32; 3]) -> Oklab {
        Oklab::of_light(steps.map(|v| v / 255.0))
    }

    fn grey(light: f32) -> Oklab {
        Oklab::of_light([light; 3])
    }

    /// With the shared fraction off, a grey is the byte the 256-entry table had for it.
    #[test]
    fn without_neighbours_every_grey_keeps_its_byte() {
        let light: Vec<Oklab> = (0..=255).map(|c| grey(light_of_code(c as f32))).collect();
        let table: Vec<[u8; 3]> = (0..=255)
            .map(|c| [((c as f32 / 255.0).powf(2.2) * 255.0).round() as u8; 3])
            .collect();
        for rounding in [Rounding::Alone, Rounding::Drawn] {
            assert_eq!(
                rgb(stage(rounding).render(&light, 1.0, 1.0)),
                table,
                "{rounding:?}"
            );
        }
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

    /// The picture's mean, as the worker gives it, is the same light as the colour of a Solid.
    #[test]
    fn a_strip_nobody_counted_shows_a_picture_as_it_shows_a_colour() {
        let mut stage = stage(Rounding::Shared);
        stage.set_uncounted(Some(300));
        let orange = [255.0, 120.0, 30.0].map(light_of_code);
        let solid = stage.render_drawn(&[[255, 120, 30]], 1.0).to_vec();
        stage.set_uncounted(Some(300));
        assert_eq!(stage.render(&[Oklab::of_light(orange)], 1.0, 1.0), solid);
        let of = |c: usize| solid.iter().map(|led| f32::from(led[c])).sum::<f32>();
        assert!((of(1) / of(0) - orange[1] / orange[0]).abs() < 0.03);
    }

    #[test]
    fn eight_neighbours_mix_the_light_between_two_bytes() {
        for eighths in 0..=80 {
            let wanted = eighths as f32 / 8.0;
            let mut stage = stage(Rounding::Shared);
            let bytes = stage.render(&[steps([wanted; 3]); 8], 1.0, 1.0);
            let mixed: f32 = bytes.iter().map(|b| f32::from(b[0])).sum::<f32>() / 8.0;
            assert_eq!(mixed, wanted);
        }
    }

    #[test]
    fn a_dark_colour_is_lit_in_all_its_channels_or_in_none() {
        // (19, 21, 19) on a screen. Each channel by itself, one of the eight came out green.
        let mut stage = stage(Rounding::Shared);
        let bytes = stage.render(&[steps([0.84, 1.05, 0.84]); 8], 1.0, 1.0);
        for &[r, g, b, _] in bytes {
            assert!(r == g && g == b, "{bytes:?}");
        }
        // A channel far under the brightest goes on by itself: brown stays brown.
        let bytes = stage.render(&[steps([1.6, 0.7, 0.2]); 8], 1.0, 1.0);
        let mean = |c: usize| bytes.iter().map(|b| f32::from(b[c])).sum::<f32>() / 8.0;
        assert!(mean(0) > 1.4 && (0.4..1.0).contains(&mean(1)) && mean(2) < 0.4);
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

    #[test]
    fn noise_under_the_hold_flips_no_byte() {
        let mut stage = stage(Rounding::Shared);
        // On the very edge of a step for the first of the eight.
        let edge = 5.0 - SHARES[0];
        let first = stage.render(&[steps([edge; 3]); 8], 1.0, 1.0).to_vec();
        for n in 0..50 {
            let off = if n % 2 == 0 { 0.04 } else { -0.04 };
            assert_eq!(stage.render(&[steps([edge + off; 3]); 8], 1.0, 1.0), first);
        }
    }

    #[test]
    fn another_strip_length_starts_over() {
        let mut stage = stage(Rounding::Shared);
        stage.render(&[grey(1.0); 8], 1.0, 1.0);
        assert_eq!(rgb(stage.render(&[grey(0.0); 3], 1.0, 1.0)), [[0; 3]; 3]);
    }

    /// A white LED takes over what the three share, before anything is rounded.
    #[test]
    fn a_white_led_takes_over_the_shared_light() {
        let mut stage = OutputStage::new(EncoderPlan::default(), Rounding::Shared, true);
        let light = steps([20.25, 10.5, 10.5]);
        let bytes = stage.render(&[light; 8], 1.0, 1.0);
        let mixed = |c: usize| bytes.iter().map(|b| f32::from(b[c])).sum::<f32>() / 8.0;
        assert_eq!(
            [mixed(0), mixed(1), mixed(2), mixed(3)],
            [9.75, 0.0, 0.0, 10.5]
        );
    }

    /// A warm white LED shows warm white by itself, and white with the green and blue it lacks. What the
    /// four make together is the light that was asked for.
    #[test]
    fn a_white_led_of_its_own_colour_takes_over_what_it_can_make() {
        use super::super::wire::LedWhiteTone;
        let warm = [1.0, 0.477, 0.154];
        for (rounding, slack) in [(Rounding::Shared, 0.51), (Rounding::Drawn, 0.51)] {
            let plan = EncoderPlan::default().with_white_tone(LedWhiteTone::Warm);
            let mut stage = OutputStage::new(plan, rounding, true);
            let bytes = stage.render(&[Oklab::of_light(warm.map(|v| v * 0.5)); 8], 1.0, 1.0);
            for &[r, g, b, w] in bytes {
                assert!(
                    r <= 1 && g <= 1 && b <= 1 && w.abs_diff(128) <= 1,
                    "{bytes:?}"
                );
            }
            let mixed = |bytes: &[[u8; 4]], c: usize| {
                bytes.iter().map(|b| f32::from(b[c])).sum::<f32>() / 8.0
            };
            for light in [[1.0; 3], [0.3, 0.6, 0.2], [0.8, 0.1, 0.0]] {
                let bytes = stage.render(&[Oklab::of_light(light); 8], 1.0, 1.0);
                let white = mixed(bytes, 3);
                for c in 0..3 {
                    let made = mixed(bytes, c) + white * warm[c];
                    let asked = light[c] * 255.0;
                    assert!(
                        (made - asked).abs() < 2.0 * slack,
                        "{light:?}: {made} for {asked}"
                    );
                }
            }
        }
        // The one that is not told is what it always was.
        let shown = |tone| {
            let plan = EncoderPlan::default().with_white_tone(tone);
            let mut stage = OutputStage::new(plan, Rounding::Drawn, true);
            stage.render_drawn(&[[200, 150, 90]], 1.0)[0]
        };
        assert_eq!(shown(LedWhiteTone::Neutral), [123, 53, 0, 26]);
        assert_ne!(shown(LedWhiteTone::Cool), shown(LedWhiteTone::Neutral));
    }

    /// Dimmed before it is rounded: at a tenth, dark tones are still apart on the wall.
    #[test]
    fn brightness_comes_before_the_rounding() {
        let mut stage = stage(Rounding::Shared);
        let mut wall = |code: f32| {
            let light = [grey(light_of_code(code)); 8];
            let bytes = stage.render(&light, 1.0, 0.1);
            bytes.iter().map(|b| u32::from(b[0])).sum::<u32>()
        };
        let levels: Vec<u32> = (30..=90).step_by(10).map(|c| wall(c as f32)).collect();
        assert!(levels.windows(2).all(|w| w[1] > w[0]), "{levels:?}");
    }

    #[test]
    fn a_correction_followed_shows_with_the_next_frame() {
        let mut stage = stage(Rounding::Drawn);
        let light = [grey(light_of_code(128.0)); 2];
        assert_eq!(rgb(stage.render(&light, 1.0, 1.0)), [[56; 3]; 2]);
        stage
            .plan_mut()
            .follow(&EncoderPlan::new(&ColorCorrectionConfig {
                gamma_r: 1.0,
                gamma_g: 1.0,
                gamma_b: 1.0,
                ..ColorCorrectionConfig::default()
            }));
        assert_eq!(rgb(stage.render(&light, 1.0, 1.0)), [[128; 3]; 2]);
    }
}
