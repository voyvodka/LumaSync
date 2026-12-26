mod boards;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

use crate::driver::{
    ms, secs, Before, Card, Driver, Duration, End, Frame, Held, Link, Look, Out, Outcome, Pace,
    Part, Seek, Setup, Trouble, UserStep, Wire,
};
use crate::light::{Profile, Rgb8};
use crate::shape::{CountFrom, Shape};

/// The addressable headers of an MSI board with Mystic Light: one light per header.
/// docs/architecture/light-brands/msi.md.
pub struct Msi;

pub struct Session {
    header: u8,
    /// The board's settings as the user has them.
    own: Vec<u8>,
    held: [bool; 2],
}

/// The settings of the whole board. The last byte says whether they go to flash.
const SETTINGS: usize = 185;
const SETTINGS_ID: u8 = 0x52;
const COLOURS_ID: u8 = 0x53;
/// Every frame has room for the longest strip.
const FRAME: usize = 5 + 3 * 240;

const NAMES: [&str; 2] = ["JRAINBOW1 / JARGB_V2_1", "JRAINBOW2 / JARGB_V2_2"];
const MOST: [u8; 2] = [200, 240];
/// Where each header's settings begin, and how long they are.
const HEADERS: [usize; 2] = [31, 42];
const HEADER: usize = 11;
/// The mode and the flags of the lights on the board itself.
const BOARD_MODE: usize = 74;
const BOARD_FLAGS: usize = 82;

const PER_LED: u8 = 0x25;
const OWN_COLOUR: u8 = 0x80;
const FULL: u8 = 0x29;
/// The headers do what the board's own lights do.
const FOLLOWERS: u8 = 0x0E;

/// Between two reports, written or read. [`Card::apart`] knows of the written ones only.
const APART: Duration = ms(13);

fn settings(link: &mut dyn Link) -> Outcome<Vec<u8>> {
    link.pause(APART)?;
    // Windows hands over one byte more than there is.
    let mut settings = link.feature(SETTINGS_ID, SETTINGS + 1)?;
    link.pause(APART)?;
    // Boards with a shorter or longer report have it laid out differently.
    if !(SETTINGS..=SETTINGS + 1).contains(&settings.len()) || settings[0] != SETTINGS_ID {
        return Err(Trouble::Unsupported);
    }
    settings.truncate(SETTINGS);
    Ok(for_now(settings))
}

/// Never to flash, which wears out, and which a wrong setting would outlive a restart in.
fn for_now(mut settings: Vec<u8>) -> Vec<u8> {
    settings[SETTINGS - 1] = 0;
    settings
}

fn modes(settings: &[u8]) -> [u8; 3] {
    [HEADERS[0], HEADERS[1], BOARD_MODE].map(|at| settings[at])
}

/// It is not in a mode of the user's: only an app that sends colours sets this one.
fn takes_colours(settings: &[u8]) -> bool {
    settings[BOARD_MODE] == PER_LED
}

/// The user's settings, with a colour per LED for the headers we hold. The other keeps its effect.
fn direct(own: &[u8], held: [bool; 2]) -> Vec<u8> {
    let mut settings = own.to_vec();
    for ((at, most), _) in HEADERS
        .into_iter()
        .zip(MOST)
        .zip(held)
        .filter(|(_, held)| *held)
    {
        let header = &mut settings[at..at + HEADER];
        header.fill(0);
        (header[0], header[4], header[8], header[10]) = (PER_LED, FULL, OWN_COLOUR, most);
    }
    // No header takes colours unless the board's own lights are in that mode too.
    settings[BOARD_MODE] = PER_LED;
    settings[BOARD_FLAGS] = (settings[BOARD_FLAGS] | OWN_COLOUR) & !FOLLOWERS;
    settings
}

/// Which of the two are held.
fn headers_of(held: &[Held]) -> [bool; 2] {
    [0, 1].map(|header| held.iter().any(|held| held.part == header))
}

fn unpack(saved: &Value) -> Option<Vec<u8>> {
    let settings = STANDARD.decode(saved.as_str()?).ok()?;
    (settings.len() == SETTINGS && settings[0] == SETTINGS_ID).then(|| for_now(settings))
}

/// What the user had, when the board no longer says it: with the first light we took it from.
fn saved(held: &[Held]) -> Option<Vec<u8>> {
    held.iter().find_map(|held| unpack(held.saved("settings")))
}

fn colours(header: u8, light: &[Rgb8], out: &mut Vec<u8>) {
    out.extend([COLOURS_ID, PER_LED, 4, header, 0]);
    out.extend(light.iter().flat_map(|light| light.bytes()));
    out.resize(FRAME, 0);
}

fn blacken(link: &mut dyn Link, header: u8) -> Outcome<()> {
    let mut black = Vec::new();
    colours(header, &[], &mut black);
    link.send(&black)
}

/// This header takes colours, beside those we hold already, and is black.
fn take(link: &mut dyn Link, header: u8, own: &[u8]) -> Outcome<()> {
    let now = settings(link)?;
    let mut held = headers_of(&link.held());
    held[usize::from(header)] = true;
    let wanted = direct(own, held);
    if now != wanted {
        link.send(&wanted)?;
    }
    blacken(link, header)
}

impl Driver for Msi {
    const CARD: Card = Card {
        brand: "msi",
        seek: Seek::Hid(&boards::BOARDS),
        wire: Wire::Hid { feature: true },
        answers: true,
        apart: APART,
    };
    type Light = Rgb8;
    type Session = Session;

    fn parts(link: &mut dyn Link, setup: &Setup) -> Outcome<Vec<Part>> {
        let headers = boards::headers(setup.usb.as_ref())?;
        settings(link)?;
        Ok((0..)
            .zip(NAMES)
            .take(headers)
            .map(|(part, name)| Part {
                part,
                kind: None,
                identity: None,
                name: Some(name.to_owned()),
            })
            .collect())
    }

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        let zones = setup.zones_by_hand()?;
        let headers = boards::headers(setup.usb.as_ref())?;
        let most = MOST
            .iter()
            .take(headers)
            .nth(setup.part.into())
            .ok_or(Trouble::Unsupported)?;
        if zones > u16::from(*most) {
            return Err(Trouble::NeedsUser(UserStep::SetZoneCount));
        }
        let now = settings(link)?;
        let header = setup.part as u8;
        let ours = takes_colours(&now);
        let known = setup.before.as_ref();
        let known = known.and_then(|before| unpack(&before.0["settings"]));
        // A restart of the computer ends that mode, so exactly what we would set is what we did set.
        let is_what_we_set = known.is_some_and(|known| {
            let mut held = headers_of(&link.held());
            held[usize::from(header)] = true;
            now == direct(&known, held)
        });
        let own = if ours {
            saved(&link.held())
        } else {
            Some(now.clone())
        };
        Ok(Look {
            profile: Profile {
                supply: Profile::header_supply(zones),
                order: setup.order.unwrap_or(Profile::LINEAR.order),
                ..Profile::LINEAR
            },
            pace: Pace {
                gap: ms(33),
                hard: true,
                closest: None,
                refresh: secs(1),
                check: Some(secs(10)),
                in_flight: None,
            },
            before: Some(Before(json!({
                "header": header,
                "settings": own.as_ref().map(|own| STANDARD.encode(own)),
            }))),
            streaming: match (ours, is_what_we_set) {
                (true, true) => Some(true),
                (true, false) => None,
                (false, _) => Some(false),
            },
            ..Look::new(
                Shape::Chain { zones },
                CountFrom::User,
                Session {
                    header,
                    own: own.unwrap_or(now),
                    held: [false; 2],
                },
            )
        })
    }

    fn enter(link: &mut dyn Link, _: Option<&Before>, session: &mut Session) -> Outcome<()> {
        session.held = headers_of(&link.held());
        take(link, session.header, &session.own)
    }

    fn frame(session: &mut Session, frame: &Frame<Rgb8>, out: &mut Out) {
        colours(session.header, frame.light, out.packet());
    }

    fn held(session: &mut Session, held: &[Held]) {
        session.held = headers_of(held);
    }

    /// The vendor's program may have set another mode.
    fn check(session: &mut Session, out: &mut Out) {
        out.push(direct(&session.own, session.held));
    }

    fn leave(
        link: &mut dyn Link,
        before: Option<&Before>,
        _: Option<&mut Session>,
        end: End,
    ) -> Outcome<()> {
        let Some(Before(before)) = before else {
            return Ok(());
        };
        let header = before["header"].as_u64().filter(|header| *header < 2);
        let header = header.ok_or(Trouble::Garbled("before"))? as u8;
        let mut held = link.held();
        held.retain(|held| held.part != u16::from(header));
        let now = settings(link)?;
        let own = match &before["settings"] {
            Value::Null => saved(&held),
            settings => Some(unpack(settings).ok_or(Trouble::Garbled("before"))?),
        };
        if end == End::Dark {
            return take(link, header, &own.unwrap_or(now));
        }
        // Its strip keeps what it was last sent where no effect paints over it.
        blacken(link, header)?;
        let Some(own) = own else {
            return Ok(());
        };
        let wanted = if held.is_empty() {
            own
        } else {
            direct(&own, headers_of(&held))
        };
        link.send(&wanted)?;
        let now = settings(link)?;
        if modes(&now) == modes(&wanted) {
            Ok(())
        } else {
            Err(Trouble::Refused(now[HEADERS[usize::from(header)]].into()))
        }
    }
}
