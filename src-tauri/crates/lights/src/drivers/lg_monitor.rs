use crate::driver::{
    ms, Before, Card, Driver, End, Frame, Hid, Link, Look, Out, Outcome, Pace, Seek, Setup, Wire,
};
use crate::light::{Profile, Rgb8};
use crate::shape::{CountFrom, Shape};

/// The ring of LEDs behind LG's UltraGear monitors with "Sphere Lighting".
/// docs/architecture/light-brands/lg_monitor.md.
pub struct LgMonitor;

const LEDS: usize = 48;
/// Behind the zero every report begins with.
const REPORT: usize = 64;

const COLOURS: [u8; 3] = [0xC1, 0x02, 0x91];
const MODE: u8 = 0xCA;
const POWER: u8 = 0xCF;

/// The mode in which the monitor takes colours from the computer.
const SYNC: [u8; 2] = [3, 8];
/// The first of the user's own colours, which it also shows in that mode when no picture comes.
const FIRST_COLOUR: [u8; 2] = [3, 1];
const ON: [u8; 2] = [1, 0];
const OFF: [u8; 2] = [2, 0];

/// A colour byte of 0 can crash the monitor.
const DARKEST: u8 = 1;

/// `53 43`, the payload, all of it exclusive-ored, `45 44`; cut into reports.
fn message(payload: impl IntoIterator<Item = u8>, mut each: impl FnMut(&[u8])) {
    let mut whole = [0; 3 * REPORT];
    let mut len = 0;
    let mut check = 0;
    for byte in [0x53, 0x43].into_iter().chain(payload) {
        whole[len] = byte;
        check ^= byte;
        len += 1;
    }
    whole[len..len + 3].copy_from_slice(&[check, 0x45, 0x44]);
    for part in whole[..(len + 3).next_multiple_of(REPORT)].chunks(REPORT) {
        let mut report = [0; 1 + REPORT];
        report[1..].copy_from_slice(part);
        each(&report);
    }
}

fn order(link: &mut dyn Link, kind: u8, value: [u8; 2]) -> Outcome<()> {
    let mut sent = Ok(());
    message([kind, 2, 2, value[0], value[1]], |report| {
        sent = link.send(report);
    });
    sent
}

impl Driver for LgMonitor {
    const CARD: Card = Card {
        brand: "lg_monitor",
        seek: Seek::Hid(&[Hid::id(0x043E, 0x9A8A).usage(0xFF01, 1)]),
        wire: Wire::Hid { feature: false },
        answers: false,
        apart: ms(0),
    };
    type Light = Rgb8;
    type Session = ();

    fn look(_: &mut dyn Link, setup: &Setup) -> Outcome<Look<()>> {
        let (zones, count_from) = match setup.zones_or(LEDS as u16) {
            (zones, CountFrom::User) => (zones, CountFrom::User),
            (zones, _) => (zones, CountFrom::Table),
        };
        Ok(Look {
            profile: Profile::LINEAR,
            pace: Pace {
                gap: ms(33),
                hard: true,
                closest: None,
                // Without pictures it falls back to a colour of its own.
                refresh: ms(500),
                check: None,
                in_flight: None,
            },
            ..Look::new(Shape::Chain { zones }, count_from, ())
        })
    }

    fn enter(link: &mut dyn Link, _: Option<&Before>, _: &mut ()) -> Outcome<()> {
        order(link, POWER, ON)?;
        order(link, MODE, SYNC)
    }

    fn frame(_: &mut (), frame: &Frame<Rgb8>, out: &mut Out) {
        let colours = frame.light.iter().map(|light| light.bytes());
        let colours = colours.chain(std::iter::repeat([0; 3])).take(LEDS);
        let bytes = colours.flatten().map(|byte| byte.max(DARKEST));
        message(COLOURS.into_iter().chain([0]).chain(bytes), |report| {
            out.push(report);
        });
    }

    fn leave(link: &mut dyn Link, _: Option<&Before>, _: Option<&mut ()>, end: End) -> Outcome<()> {
        match end {
            // A black picture alone would turn into its own colour a moment later.
            End::Dark => order(link, POWER, OFF),
            End::PutBack => order(link, MODE, FIRST_COLOUR),
        }
    }
}
