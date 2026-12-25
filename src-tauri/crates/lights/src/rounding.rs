//! The one rounding: from light to bytes, for the app's own strips and for every brand. Why it rounds
//! as it does: docs/architecture/picture-quality.md, "One rounding, at the end".

/// How what no byte can say of a light is settled.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rounding {
    /// Eight neighbours on a wall share it: each rounds at its own place in the step, and the light
    /// they mix has eight levels where a byte has one.
    Shared,
    /// To the nearest byte, held against noise: a light with nothing beside it to mix with.
    Alone,
    /// To the nearest byte and nothing else: a picture we drew, which arrives as it was drawn.
    Drawn,
}

/// Where in a step each of eight neighbours rounds up. Bits reversed, so that however many of them
/// are up they are spread evenly; and it stands still, because at 23 to 60 sends a second a light
/// that took turns would blink.
pub const SHARES: [f32; 8] = [
    0.0625, 0.5625, 0.3125, 0.8125, 0.1875, 0.6875, 0.4375, 0.9375,
];

/// A byte is kept until its light is this far past its step, so noise does not flip it. It has to
/// stay under the smallest share: at 0.15 the LED with the largest one held its last step for ever
/// after the picture went black.
pub const HOLD: f32 = 0.05;

/// Below this many steps a colour is one decision: the brightest channel says whether the LED is lit,
/// and those near it follow in proportion. Each on its own, (0.84, 1.05, 0.84) came out green.
const ONE_DECISION: f32 = 2.0;

/// Lights worked on at once: as many as share a fraction.
pub const LANES: usize = SHARES.len();

/// `N` channels of eight lights side by side: the loops over them are what the compiler turns into
/// vector instructions.
pub type Lanes<const N: usize> = [[f32; LANES]; N];

/// A white LED that makes what red, green and blue make together.
pub const NEUTRAL: [f32; 3] = [1.0; 3];

/// A byte no light is close to, so nothing is kept of it.
const NOTHING_HELD: f32 = -9.0;

/// The bytes of a row of lights, and what the next picture needs of them.
#[derive(Default)]
pub struct Rounded {
    /// Red, green, blue and white in that order; the wire's order is for whoever packs them.
    bytes: Vec<[u8; 4]>,
    /// The bytes of the last light, eight lights to an entry, while they may still hold.
    held: Vec<Lanes<4>>,
}

impl Rounded {
    pub fn bytes(&self) -> &[[u8; 4]] {
        &self.bytes
    }

    /// `lights` that were measured. `light` says what red, green and blue of eight of them are, `white` is
    /// the light of a white LED that takes over its part of that, and `encode` turns the four into steps of
    /// the wire where they are not yet. The whole steps are the bytes. [`Rounding::Drawn`] is
    /// [`Self::draw`]'s.
    // Generic, so it is compiled where it is called, as one loop with the colour work in `light`. The four
    // channels are made and changed in place: handed over by value the loop took 6 % longer.
    #[inline]
    pub fn settle<T>(
        &mut self,
        lights: &[T],
        rounding: Rounding,
        white: Option<[f32; 3]>,
        light: impl Fn(&[T]) -> Lanes<3>,
        encode: impl Fn(&mut Lanes<4>),
    ) {
        let count = lights.len();
        if self.bytes.len() != count || self.held.is_empty() {
            self.bytes.clear();
            self.bytes.resize(count, [0; 4]);
            self.held.clear();
            self.held
                .resize(count.div_ceil(LANES), [[NOTHING_HELD; LANES]; 4]);
        }
        let share = match rounding {
            Rounding::Shared => SHARES,
            _ => [0.5; LANES],
        };
        let row = lights.chunks(LANES).zip(self.bytes.chunks_mut(LANES));
        for ((lights, bytes), held) in row.zip(&mut self.held) {
            let [r, g, b] = light(lights);
            let mut four = [r, g, b, [0.0; LANES]];
            if let Some(tone) = white {
                share_with_white(&mut four, tone);
            }
            encode(&mut four);
            settle_lanes(&four, &share, held);
            for (i, bytes) in bytes.iter_mut().enumerate() {
                *bytes = std::array::from_fn(|c| held[c][i] as i32 as u8);
            }
        }
    }

    /// `lights` from 0 to 1, each to its nearest byte.
    #[inline]
    pub fn draw(&mut self, lights: impl Iterator<Item = [f32; 3]>, white: Option<[f32; 3]>) {
        let byte = |v: f32| (v * 255.0).round() as u8;
        self.put(lights.map(|light| {
            if let Some(tone) = white.filter(|tone| *tone != NEUTRAL) {
                let (rest, w) = take_white(light, tone);
                let [r, g, b] = rest.map(byte);
                return [r, g, b, byte(w)];
            }
            // On the bytes, so a drawn colour adds up to the bytes it has without a white LED.
            let [r, g, b] = light.map(byte);
            let w = white.map_or(0, |_| r.min(g).min(b));
            [r - w, g - w, b - w, w]
        }));
    }

    /// `bytes` as they are, and nothing of them is held.
    #[inline]
    pub(crate) fn put(&mut self, bytes: impl Iterator<Item = [u8; 4]>) {
        self.held.clear();
        self.bytes.clear();
        self.bytes.extend(bytes);
    }
}

/// As much of `light` as a white LED of this colour can take over, and what is left for the others.
#[inline(always)]
pub(crate) fn take_white(light: [f32; 3], tone: [f32; 3]) -> ([f32; 3], f32) {
    let w = (light[0] / tone[0])
        .min(light[1] / tone[1])
        .min(light[2] / tone[2]);
    let rest = std::array::from_fn(|c| (light[c] - w * tone[c]).max(0.0));
    (rest, w)
}

/// Hands a white LED of this colour what it can take over of eight lights.
#[inline(always)]
fn share_with_white(light: &mut Lanes<4>, tone: [f32; 3]) {
    for i in 0..LANES {
        let (rest, w) = take_white([light[0][i], light[1][i], light[2][i]], tone);
        for (channel, rest) in light.iter_mut().zip(rest) {
            channel[i] = rest;
        }
        light[3][i] = w;
    }
}

/// `steps` to whole ones: rounded up from `share` of a step on, the last one kept while they are
/// close to it.
#[inline(always)]
fn settle_lanes(steps: &Lanes<4>, share: &[f32; LANES], held: &mut Lanes<4>) {
    let mut brightest = [0.0f32; LANES];
    for (steps, held) in steps.iter().zip(held.iter_mut()) {
        for i in 0..LANES {
            let (at, last) = (steps[i] + share[i], held[i]);
            let close = at > last - HOLD && at < last + 1.0 + HOLD;
            let whole = if close { last } else { (at as i32) as f32 };
            held[i] = if steps[i] > 0.0 { whole } else { 0.0 };
            brightest[i] = brightest[i].max(steps[i]);
        }
    }
    for i in 0..LANES {
        let brightest = brightest[i];
        if brightest <= 0.0 || brightest >= ONE_DECISION {
            continue;
        }
        let lead = (0..4)
            .find(|&c| steps[c][i] == brightest)
            .map_or(0.0, |c| held[c][i]);
        for c in 0..4 {
            // One under half goes on by itself: following too, it would pull a warm brown to red.
            if steps[c][i] >= brightest / 2.0 {
                held[c][i] = (lead * steps[c][i] / brightest + 0.5) as i32 as f32;
            }
        }
    }
}
