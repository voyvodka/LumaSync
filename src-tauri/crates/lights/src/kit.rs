//! Serial kits: a brand is a few constants and one packing function. Everything else a serial light
//! needs is written once, here.
use std::marker::PhantomData;

use crate::driver::{
    ask, ms, Card, Driver, Duration, Frame, Link, Look, Met, Out, Outcome, Pace, Setup, Trouble,
    Wire,
};
use crate::light::{Profile, Rgbx8};
use crate::shape::{CountFrom, Shape};

pub trait Kit: Send + Sync + 'static {
    const CARD: Card;
    /// Shorter than the time after which the kit goes dark by itself.
    const REFRESH: Duration = ms(1000);
    const HELLO: Option<Hello> = None;
    /// Brightness has a byte of its own on the wire.
    const LEVEL_APART: bool = false;
    /// The framing can carry a white LED per pixel.
    const WHITE: bool = false;
    /// Its board hands the LEDs their colours by itself and hears nothing meanwhile. `false`: a chip does
    /// that for it.
    const DEAF: bool = true;
    /// The highest colour byte: 254 where 255 ends a frame.
    const TOP: u8 = 255;

    /// One whole frame. Each pixel brings its own three or four bytes.
    fn pack(light: &[Rgbx8], level: f32, out: &mut Vec<u8>);
}

/// Asked once after the port has settled. Only a port the user chose is ever asked.
pub struct Hello {
    pub ask: &'static [u8],
    /// `None`: this is not our kit.
    pub read: fn(&[u8]) -> Option<Said>,
}

/// What a kit says of itself.
#[derive(Default)]
pub struct Said {
    pub model: Option<String>,
    /// How many LEDs that model has.
    pub zones: Option<u16>,
}

/// The [`Driver`] of a [`Kit`].
pub struct Serial<K>(PhantomData<K>);

/// The speed of a board nobody has built for another one.
pub const DEFAULT_BAUD: u32 = 115_200;

/// One WS2812B or SK6812 LED takes this long to be told its colour, and a controller hands them over
/// one by one.
pub const SHOWS_A_LED_IN: Duration = Duration::from_micros(30);
/// How long the strip's line rests before the LEDs take the colours over.
const LATCH: Duration = Duration::from_micros(300);

/// What this many bytes take on the cable, at ten bits a byte.
pub fn on_the_wire(bytes: usize, baud: u32) -> Duration {
    let a_second = u64::from(baud / 10).max(1);
    Duration::from_nanos((bytes as u64).saturating_mul(1_000_000_000) / a_second)
}

/// How long the cable is taken as busy with them: 2 % more, so that an adapter that clocks a little
/// slow builds no backlog.
pub fn wire_time(bytes: usize, baud: u32) -> Duration {
    on_the_wire(bytes, baud) * 102 / 100
}

/// How long a board shows a frame of this many LEDs. One that drives the strip by software hears nothing
/// meanwhile, and what arrives is lost. Counted above the default speed alone, whose frames always
/// went back to back.
pub fn board_time(leds: usize, baud: u32) -> Duration {
    if baud <= DEFAULT_BAUD {
        return Duration::ZERO;
    }
    SHOWS_A_LED_IN * u32::try_from(leds).unwrap_or(u32::MAX) + LATCH
}

impl<K: Kit> Driver for Serial<K> {
    const CARD: Card = K::CARD;
    const HOLDS: bool = true;
    type Light = Rgbx8;
    /// How long the board is deaf after a frame.
    type Session = Duration;

    fn met(answer: &[u8]) -> Option<Met> {
        let said = (K::HELLO?.read)(answer)?;
        Some(Met {
            model: said.model,
            ..Met::default()
        })
    }

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Duration>> {
        let Wire::Serial { baud } = K::CARD.wire else {
            return Err(Trouble::Unsupported);
        };
        let said = match K::HELLO {
            Some(hello) => Some(ask(link, hello.ask, hello.read)?),
            None => None,
        };
        let (zones, count_from) = match said.as_ref().and_then(|said| said.zones) {
            Some(zones) => match setup.zones_or(zones) {
                (zones, CountFrom::Device) => (zones, CountFrom::Table),
                by_hand => by_hand,
            },
            None => (setup.zones_by_hand()?, CountFrom::User),
        };
        let white_led = setup.white.filter(|_| K::WHITE);
        let mut packet = Vec::new();
        let dark = vec![Rgbx8::dark(white_led.is_some()); usize::from(zones)];
        K::pack(&dark, 1.0, &mut packet);
        let baud = setup.baud.unwrap_or(baud);
        let deaf = if K::DEAF {
            board_time(usize::from(zones), baud)
        } else {
            Duration::ZERO
        };
        Ok(Look {
            met: said.map(|said| Met {
                model: said.model,
                ..Met::default()
            }),
            profile: Profile {
                level_apart: K::LEVEL_APART,
                white_led,
                order: setup.order.unwrap_or(Profile::LINEAR.order),
                top: K::TOP,
                ..Profile::LINEAR
            },
            pace: Pace {
                gap: wire_time(packet.len(), baud) + deaf,
                hard: true,
                closest: None,
                refresh: K::REFRESH,
                check: None,
                in_flight: None,
            },
            ..Look::new(Shape::Chain { zones }, count_from, deaf)
        })
    }

    fn frame(deaf: &mut Duration, frame: &Frame<Rgbx8>, out: &mut Out) {
        K::pack(frame.light, frame.level, out.packet());
        out.rest(*deaf);
    }
}
