//! What the lights say of themselves: which frame they take, and where each light is.
use serde_json::Value;

use crate::driver::{Outcome, Trouble, UserStep};
use crate::shape::{Cell, MOST_ZONES};

/// The highest version is the only one that cuts a frame into several datagrams.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Version {
    One,
    Two,
    Three,
}

/// Families of the first generation. Most of its lights name none.
const FIRST_FAMILIES: [&str; 9] = ["", "A", "B", "C", "D", "E", "H", "J", "K"];
const CUTS_FRAMES: [u32; 3] = [2, 4, 14];
/// What fits one unfragmented datagram, after ten bytes of head.
const WHOLE_FRAME: usize = 1472 - 10;

pub struct Kind {
    pub count: u16,
    /// A white light in each, first on the wire.
    pub white: bool,
    first: bool,
}

impl Kind {
    /// Refuses what has no red, green and blue to set one by one, before a login throws the vendor's
    /// app out for nothing.
    pub fn read(about: &Value) -> Outcome<Self> {
        let code = about["product_code"].as_str().unwrap_or("");
        let controller = ["TWPRO", "TWPLUS", "TWP1000ETH", "TWDJ", "TMD"];
        // The edition of 2018 with red, warm white and blue: its order is not known.
        let no_green = code
            .strip_prefix("TW")
            .map(|rest| rest.trim_start_matches(|letter: char| letter.is_ascii_digit()))
            .is_some_and(|rest| rest.starts_with("GEUP") || rest.starts_with("WEUP"));
        if no_green || controller.iter().any(|name| code.starts_with(name)) {
            return Err(Trouble::Unsupported);
        }
        let white = match about["led_profile"].as_str() {
            None | Some("RGB") => false,
            Some("RGBW") => true,
            Some(_) => return Err(Trouble::Unsupported),
        };
        let count = about["number_of_led"]
            .as_u64()
            .and_then(|count| u16::try_from(count).ok())
            .filter(|count| (1..=MOST_ZONES).contains(&usize::from(*count)))
            .ok_or(Trouble::Garbled("number_of_led"))?;
        let family = about["fw_family"].as_str();
        Ok(Self {
            count,
            white,
            first: family.is_none_or(|family| FIRST_FAMILIES.contains(&family)),
        })
    }

    pub fn bytes(&self) -> usize {
        if self.white {
            4
        } else {
            3
        }
    }

    pub fn version(&self, firmware: Option<&str>) -> Outcome<Version> {
        let mut numbers = [0; 3];
        let parts = firmware
            .unwrap_or("")
            .split(|letter: char| !letter.is_ascii_digit());
        let parts = parts.filter_map(|part| part.parse::<u32>().ok());
        let read = numbers
            .iter_mut()
            .zip(parts)
            .map(|(number, part)| *number = part)
            .count();
        let count = usize::from(self.count);
        // An unreadable one is newer, not older, unless the light looks like the first generation.
        if numbers >= CUTS_FRAMES || (read == 0 && !self.first) {
            Ok(Version::Three)
        } else if self.first {
            // Its frame counts the lights in one byte.
            let fits = u8::try_from(count).is_ok();
            fits.then_some(Version::One).ok_or(Trouble::Unsupported)
        } else if count * self.bytes() <= WHOLE_FRAME {
            Ok(Version::Two)
        } else {
            Err(Trouble::NeedsUser(UserStep::UpdateFirmware))
        }
    }
}

/// A number, or a number in quotes. In seconds for the first generation, later in milliseconds.
pub fn uptime(about: &Value) -> Option<u64> {
    let uptime = &about["uptime"];
    uptime.as_u64().or_else(|| uptime.as_str()?.parse().ok())
}

/// The lights as the user mapped them with the phone, seen from the front and two wide by one high.
/// `None`: nobody has, or it is not a map of these lights.
pub fn cells(layout: &Value, count: usize) -> Option<Vec<Cell>> {
    matches!(layout["source"].as_str()?, "2d" | "3d").then_some(())?;
    let places = layout["coordinates"].as_array()?;
    (places.len() == count).then_some(())?;
    let axis = |name: &str| -> Option<Vec<f64>> {
        let values = places.iter().map(|place| place[name].as_f64());
        values.collect()
    };
    let (x, y) = (centred(&axis("x")?, 2.0)?, centred(&axis("y")?, 1.0)?);
    if x.iter().chain(&y).all(|place| *place == 0.0) {
        return None;
    }
    let size = (2.0 / count as f32).sqrt();
    let cell = |(x, y)| Cell { x, y, size };
    Some(x.into_iter().zip(y).map(cell).collect())
}

/// Stretched to `span` around zero: some maps leave the range they are said to have.
fn centred(values: &[f64], span: f64) -> Option<Vec<f32>> {
    let low = values.iter().copied().fold(f64::INFINITY, f64::min);
    let high = values.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let extent = high - low;
    extent.is_finite().then(|| {
        let place = |value: &f64| {
            if extent > 0.0 {
                (((value - low) / extent - 0.5) * span) as f32
            } else {
                0.0
            }
        };
        values.iter().map(place).collect()
    })
}
