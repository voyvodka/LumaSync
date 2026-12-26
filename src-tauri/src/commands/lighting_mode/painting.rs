//! Lights in colours of their own under Solid: stretches of a light's length, laid over the colour of all.
//! `src/shared/contracts/painting.ts` keeps and lays them the same way, held together by
//! `__tests__/fixtures/painting.parity.json`. See docs/architecture/device-output.md.

use std::collections::BTreeMap;

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use super::config::{rounded_into, wire_channel, SolidColorPayload, SOLID_KELVIN_RANGE};

/// `PAINT_LENGTH` in `painting.ts`: the length of every light, whatever it is made of.
pub(crate) const PAINT_LENGTH: u16 = 10_000;
/// `PAINT_LIMITS`: a light, or a painting, that goes over one is left out whole.
const MAX_OF_A_LIGHT: usize = 32;
const MAX_IN_ALL: usize = 64;
const MAX_KEY: usize = 80;

/// `Stretch` in `painting.ts`: `from` up to and without `to`, the first LED on the wire at 0.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Stretch {
    from: u16,
    to: u16,
    r: u8,
    g: u8,
    b: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    kelvin: Option<u16>,
    /// In whole percents beside everybody's brightness; absent for 100.
    #[serde(skip_serializing_if = "Option::is_none")]
    share: Option<u8>,
}

/// The painted lights by their key, each sorted and without an overlap. Sparse: what is in no stretch has the
/// colour of all.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Painted(BTreeMap<String, Vec<Stretch>>);

/// The colour of one part of a light, and how much of everybody's brightness it has.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct PartColour {
    pub(crate) rgb: [u8; 3],
    /// Whole percents.
    pub(crate) share: u8,
}

/// The light of `parts`, each at its share, by a `correct` that is asked once for each colour in a row. The share
/// is of the light and not of the code before its gamma, where 30 % would come to 7.
pub(crate) fn lights_of(
    parts: &[PartColour],
    correct: impl Fn([u8; 3]) -> [f32; 3],
) -> Vec<[f32; 3]> {
    let mut last: Option<(PartColour, [f32; 3])> = None;
    let light = |part: &PartColour| match last {
        Some((of, light)) if of == *part => light,
        _ => {
            let light = correct(part.rgb).map(|v| v * f32::from(part.share) / 100.0);
            last = Some((*part, light));
            light
        }
    };
    parts.iter().map(light).collect()
}

impl Stretch {
    fn read(value: &Value) -> Option<Self> {
        let place = |key: &str| {
            let at = value.get(key)?.as_f64()?;
            let is_place = at.fract() == 0.0 && (0.0..=f64::from(PAINT_LENGTH)).contains(&at);
            is_place.then_some(at as u16)
        };
        let channel = |key: &str| {
            let channel = value.get(key)?;
            channel.as_f64()?;
            Some(wire_channel(Some(channel)))
        };
        let (from, to) = (place("from")?, place("to")?);
        let stretch = Self {
            from,
            to,
            r: channel("r")?,
            g: channel("g")?,
            b: channel("b")?,
            kelvin: rounded_into(value.get("kelvin"), SOLID_KELVIN_RANGE),
            share: rounded_into(value.get("share"), (0, 100))
                .filter(|share| *share < 100)
                .map(|share| share as u8),
        };
        (from < to).then_some(stretch)
    }

    /// A white is its temperature: the r, g and b beside it are only what is derived from it.
    fn is_same_look(&self, other: &Self) -> bool {
        self.share == other.share
            && self.kelvin == other.kelvin
            && (self.kelvin.is_some() || (self.r, self.g, self.b) == (other.r, other.g, other.b))
    }

    fn colour(&self) -> PartColour {
        PartColour {
            rgb: [self.r, self.g, self.b],
            share: self.share.unwrap_or(100),
        }
    }
}

/// `list` with `next` laid over it. What was painted last wins.
fn over(list: Vec<Stretch>, next: Stretch) -> Vec<Stretch> {
    let mut laid: Vec<Stretch> = list
        .into_iter()
        .flat_map(|one| {
            let before = Stretch {
                to: one.to.min(next.from),
                ..one
            };
            let after = Stretch {
                from: one.from.max(next.to),
                ..one
            };
            [before, after]
        })
        .filter(|one| one.from < one.to)
        .collect();
    laid.push(next);
    laid.sort_by_key(|one| one.from);
    laid.dedup_by(|one, last| {
        let joins = last.to == one.from && last.is_same_look(one);
        if joins {
            last.to = one.to;
        }
        joins
    });
    laid
}

impl Painted {
    fn read(value: &Value) -> Option<Self> {
        // Sorted by key, so what goes over a limit is the same light in both languages.
        let lights: BTreeMap<_, _> = value.as_object()?.iter().collect();
        let mut kept = BTreeMap::new();
        let mut count = 0;
        for (key, list) in lights {
            let Some(list) = list.as_array().filter(|list| list.len() <= MAX_IN_ALL) else {
                continue;
            };
            if key.is_empty() || key.chars().count() > MAX_KEY {
                continue;
            }
            let stretches = list.iter().filter_map(Stretch::read).fold(Vec::new(), over);
            let is_too_much =
                stretches.len() > MAX_OF_A_LIGHT || count + stretches.len() > MAX_IN_ALL;
            if stretches.is_empty() || is_too_much {
                continue;
            }
            count += stretches.len();
            kept.insert(key.clone(), stretches);
        }
        Some(Self(kept))
    }

    /// One that is no painting is none, as one that is absent, and never fails what it is a part of.
    pub(super) fn read_leniently<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Option<Self>, D::Error> {
        let value = Option::<Value>::deserialize(deserializer)?;
        Ok(value.as_ref().and_then(Self::read))
    }

    /// Neither the file nor a snapshot says that nothing is painted.
    pub(super) fn says_nothing(painted: &Option<Self>) -> bool {
        painted.as_ref().is_none_or(|painted| painted.0.is_empty())
    }

    /// The whole map, for lights that are not there too.
    fn is_alike(&self, other: &Self) -> bool {
        self.0.len() == other.0.len()
            && self.0.iter().zip(&other.0).all(|(own, others)| {
                own.0 == others.0
                    && own.1.len() == others.1.len()
                    && own
                        .1
                        .iter()
                        .zip(others.1)
                        .all(|(a, b)| (a.from, a.to) == (b.from, b.to) && a.is_same_look(b))
            })
    }
}

impl SolidColorPayload {
    /// A sender that does not name the painting does not erase it: one that means to says `{}`.
    pub(crate) fn inherit_painted(&mut self, from: Option<&Self>) {
        if self.painted.is_none() {
            self.painted = from.and_then(|payload| payload.painted.clone());
        }
        self.painted.get_or_insert_default();
    }

    /// What a file or a scene holds is all there is to it: no painting named is nothing painted.
    pub(crate) fn said_in_full(mut self) -> Self {
        self.painted.get_or_insert_default();
        self
    }

    /// As a snapshot has it: in the colours it shows, and naming a painting only where something is painted.
    pub(super) fn shown(self) -> Self {
        let mut shown = self.resolved();
        shown.painted = shown.painted.take().filter(|painted| !painted.0.is_empty());
        shown
    }

    /// Every white in it as the colour it shows.
    pub(super) fn resolve_painted(&mut self, white: impl Fn(u16) -> [u8; 3]) {
        let lights = self
            .painted
            .iter_mut()
            .flat_map(|painted| painted.0.values_mut());
        for stretch in lights.flatten() {
            if let Some(kelvin) = stretch.kelvin {
                [stretch.r, stretch.g, stretch.b] = white(kelvin);
            }
        }
    }

    pub(super) fn is_painted_like(&self, other: &Self) -> bool {
        let nothing = Painted::default();
        let own = self.painted.as_ref().unwrap_or(&nothing);
        own.is_alike(other.painted.as_ref().unwrap_or(&nothing))
    }

    pub(crate) fn is_painted(&self) -> bool {
        !Painted::says_nothing(&self.painted)
    }

    pub(crate) fn paints(&self, key: &str) -> bool {
        self.stretches(key).is_some()
    }

    fn stretches(&self, key: &str) -> Option<&[Stretch]> {
        self.painted.as_ref()?.0.get(key).map(Vec::as_slice)
    }

    /// The colours of a light of `parts` LEDs, zones or panels, in their order on it. A part belongs to the
    /// stretch its middle is in. `None` for a light nobody painted: it is sent the one colour, as it always was.
    pub(crate) fn colours(&self, key: &str, parts: usize) -> Option<Vec<PartColour>> {
        let stretches = self.stretches(key)?;
        let length = u64::from(PAINT_LENGTH);
        let parts = parts as u64;
        let colour = |part: u64| {
            let middle = (2 * part + 1) * length;
            let covers = |at: &&Stretch| {
                u64::from(at.from) * 2 * parts <= middle && middle < u64::from(at.to) * 2 * parts
            };
            let own = stretches.iter().find(covers);
            own.map_or(self.of_all(), Stretch::colour)
        };
        Some((0..parts).map(colour).collect())
    }

    /// The colour of a light with no parts to tell apart, a strip nobody laid out: only one that is painted from
    /// end to end has its own.
    pub(crate) fn whole(&self, key: &str) -> Option<PartColour> {
        match self.stretches(key)? {
            [one] if (one.from, one.to) == (0, PAINT_LENGTH) => Some(one.colour()),
            _ => None,
        }
    }

    pub(crate) fn of_all(&self) -> PartColour {
        PartColour {
            rgb: [self.r, self.g, self.b],
            share: 100,
        }
    }
}

/// `huePaintKey` in `src/shared/lib/painting.ts`, with the zone it is of the lamp: the lamp itself, not its channel or its area, so both may be made anew. A
/// channel of two lamps is neither's.
fn hue_paint_key(light_key: Option<&str>) -> Option<(String, u64)> {
    let (service, segment) = light_key?.split_once(':')?;
    let is_a_zone = !service.is_empty()
        && !service.contains('+')
        && !segment.is_empty()
        && segment.bytes().all(|byte| byte.is_ascii_digit());
    let at = segment.parse().unwrap_or(u64::MAX);
    is_a_zone.then(|| (format!("hue:{service}"), at))
}

/// Each channel's colour, by the `light_key` of each. The channels of one lamp are its zones in the order of their
/// segments, wherever they stand in the area. `None` where no lamp of the area is painted.
pub(crate) fn hue_colours(
    solid: &SolidColorPayload,
    light_keys: &[Option<&str>],
) -> Option<Vec<PartColour>> {
    let mut lamps: BTreeMap<String, Vec<(u64, usize)>> = BTreeMap::new();
    for (channel, key) in light_keys.iter().enumerate() {
        if let Some((lamp, segment)) = hue_paint_key(*key) {
            lamps.entry(lamp).or_default().push((segment, channel));
        }
    }
    let mut colours = vec![solid.of_all(); light_keys.len()];
    let mut is_painted = false;
    for (lamp, mut zones) in lamps {
        zones.sort_unstable();
        let Some(own) = solid.colours(&lamp, zones.len()) else {
            continue;
        };
        is_painted = true;
        for ((_, channel), colour) in zones.into_iter().zip(own) {
            colours[channel] = colour;
        }
    }
    is_painted.then_some(colours)
}

#[cfg(test)]
#[path = "painting_tests.rs"]
mod tests;
