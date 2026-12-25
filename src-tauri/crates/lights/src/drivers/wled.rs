use serde_json::json;

use crate::driver::{
    ms, secs, txt, Before, Card, Driver, Duration, End, Frame, Heard, Link, Look, Met, Method,
    News, Out, Outcome, Pace, Request, Seek, Setup, Trouble, Variant, Wire,
};
use crate::kit::SHOWS_A_LED_IN;
use crate::light::{Profile, Rgb8};
use crate::shape::{CountFrom, Shape};

/// docs/architecture/light-brands/wled.md.
pub struct Wled;

pub struct Session {
    drgb: bool,
    /// 1 to 15: WLED reads four bits, and 0 means "not used".
    number: u8,
}

const HTTP: u16 = 80;
const REALTIME: u16 = 21324;
const PER_DDP: usize = 480;
/// DRGB while a frame fits one datagram, DNRGB with a start index beyond.
const DRGB_MOST: usize = 490;
const PER_DNRGB: usize = 489;
/// Seconds until WLED goes back to its own effect.
const REALTIME_TIMEOUT: u8 = 2;
const GAP: Duration = ms(16);

/// A new picture may follow the last frame as soon as the strip has shown that one, but not at once.
fn closest(zones: u16) -> Duration {
    (SHOWS_A_LED_IN * u32::from(zones)).clamp(ms(8), GAP)
}

impl Driver for Wled {
    const CARD: Card = Card {
        brand: "wled",
        seek: Seek::Mdns("_wled._tcp.local."),
        wire: Wire::udp(4048),
        answers: true,
        apart: ms(0),
    };
    type Light = Rgb8;
    type Session = Session;

    fn met(answer: &[u8]) -> Option<Met> {
        Some(Met {
            identity: Some(
                txt(answer, "mac")
                    .filter(|mac| !mac.is_empty())?
                    .to_lowercase(),
            ),
            model: None,
            name: txt(answer, "name").map(str::to_owned),
        })
    }

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        // Any answer is a sign of life: a busy controller says 503 and still takes frames.
        let (status, info) = link.request(Request::get(HTTP, "/json/info"))?;
        let device = info["leds"]["count"]
            .as_u64()
            .and_then(|count| u16::try_from(count).ok())
            .filter(|count| *count > 0);
        // Past its own end it drops what it gets.
        let (zones, count_from) = match device.or(setup.known_zones) {
            Some(device) => setup.zones_or(device),
            None if status == 200 || setup.zones.is_some() => {
                (setup.zones_by_hand()?, CountFrom::User)
            }
            None => return Err(Trouble::Refused(i64::from(status))),
        };
        let text = |key: &str| info[key].as_str().filter(|text| !text.is_empty());
        let drgb = setup.variant == Some(Variant::Drgb);
        Ok(Look {
            met: text("mac").map(|mac| Met {
                identity: Some(mac.to_lowercase()),
                model: None,
                name: text("name").map(str::to_owned),
            }),
            profile: Profile::LINEAR,
            pace: Pace {
                gap: GAP,
                hard: false,
                closest: Some(closest(zones)),
                refresh: ms(500),
                check: Some(secs(10)),
                in_flight: None,
            },
            port: drgb.then_some(REALTIME),
            // Nothing to put back: when the stream ends it returns to its own effect.
            streaming: info["live"].as_bool(),
            ..Look::new(
                Shape::Chain { zones },
                count_from,
                Session { drgb, number: 0 },
            )
        })
    }

    fn frame(session: &mut Session, frame: &Frame<Rgb8>, out: &mut Out) {
        let light = frame.light;
        if !session.drgb {
            let last = light.len().div_ceil(PER_DDP) - 1;
            for (index, part) in light.chunks(PER_DDP).enumerate() {
                session.number = session.number % 15 + 1;
                let packet = out.packet();
                // The push flag on the last packet alone: WLED shows the frame when it sees it.
                packet.extend([0x40 | u8::from(index == last), session.number, 1, 1]);
                packet.extend(((index * PER_DDP * 3) as u32).to_be_bytes());
                packet.extend(((part.len() * 3) as u16).to_be_bytes());
                packet.extend(part.iter().flat_map(|light| light.bytes()));
            }
        } else if light.len() <= DRGB_MOST {
            let packet = out.packet();
            packet.extend([2, REALTIME_TIMEOUT]);
            packet.extend(light.iter().flat_map(|light| light.bytes()));
        } else {
            for (index, part) in light.chunks(PER_DNRGB).enumerate() {
                let packet = out.packet();
                packet.extend([4, REALTIME_TIMEOUT]);
                packet.extend(((index * PER_DNRGB) as u16).to_be_bytes());
                packet.extend(part.iter().flat_map(|light| light.bytes()));
            }
        }
    }

    fn check(_: &mut Session, out: &mut Out) {
        out.ask(Request::get(HTTP, "/json/info"));
    }

    fn heard(_: &mut Session, heard: &Heard) -> News {
        match heard {
            Heard::Reply(..) => News::Alive,
            Heard::Message(_) => News::Noise,
        }
    }

    fn leave(
        link: &mut dyn Link,
        _: Option<&Before>,
        _: Option<&mut Session>,
        end: End,
    ) -> Outcome<()> {
        if end == End::PutBack {
            return Ok(());
        }
        // Else its own effect comes back when the stream times out.
        let off = Request::send(Method::Post, HTTP, "/json/state", json!({ "on": false }));
        match link.request(off)? {
            (200..=299, answer) if answer["success"] == true => Ok(()),
            (code, _) => Err(Trouble::Refused(i64::from(code))),
        }
    }
}
