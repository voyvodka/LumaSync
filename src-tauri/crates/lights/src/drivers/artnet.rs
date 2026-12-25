use std::array::IntoIter;

use super::sacn::{OPENING, UNIVERSE};
use crate::bytes::hex;
use crate::driver::{
    ask, ms, secs, Before, Card, Driver, Duration, End, Frame, Heard, Link, Look, Met, News, Out,
    Outcome, Pace, Seek, Setup, To, Trouble, UserStep, Wire,
};
use crate::light::{Profile, Rgbx8};
use crate::shape::{CountFrom, Shape};

/// Art-Net 4: one light over as many universes as it needs.
/// docs/architecture/light-brands/artnet.md.
pub struct ArtNet;

pub struct Session {
    first: u16,
    zones: usize,
    /// Bytes of a pixel.
    channels: usize,
    /// 1 to 255, one step for each universe's next packet: 0 means "not counted".
    number: u8,
    opening: IntoIter<u8, 3>,
    /// It has answered a poll.
    answers: bool,
}

const PORT: u16 = 6454;
/// Net, sub-net and universe are 15 bits together.
const LAST_UNIVERSE: usize = 0x7FFF;
/// ArtPoll, version 14, to whoever listens to any universe from 0 to 7FFF: a poll to one address has
/// to say so. The maker is 00FF, "unknown". WLED drops one that is shorter than the whole.
const POLL: &[u8] = b"Art-Net\0\x00\x20\x00\x0E\x20\x00\x7F\xFF\x00\x00\x00\x00\x00\xFF";
/// The most a gateway to DMX takes, and the most we send to one that takes more.
const DMX_RATE: u64 = 44;
const TOP_RATE: u64 = 60;

/// ArtPollReply. Old nodes send its first 207 bytes; what is missing counts as zero.
struct Reply<'a>(&'a [u8]);

impl<'a> Reply<'a> {
    fn read(bytes: &'a [u8]) -> Option<Self> {
        (bytes.len() >= 207 && bytes.starts_with(b"Art-Net\0\x00\x21")).then_some(Self(bytes))
    }

    fn text(&self, from: usize, len: usize) -> String {
        let field = &self.0[from..from + len];
        let end = field.iter().position(|byte| *byte == 0).unwrap_or(len);
        let text = String::from_utf8_lossy(&field[..end]);
        let text: String = text.chars().filter(|char| !char.is_control()).collect();
        text.trim().to_owned()
    }

    fn who(&self) -> Met {
        let mac = &self.0[201..207];
        let names = [self.text(26, 18), self.text(44, 64)];
        Met {
            identity: mac.iter().any(|byte| *byte > 0).then(|| hex(mac)),
            model: None,
            name: names.into_iter().find(|name| !name.is_empty()),
        }
    }

    /// Consoles and visualisers answer too. A WLED is found as one.
    fn is_a_light(&self) -> bool {
        let puts_out = self.0[174..178].iter().any(|port| port & 0x80 > 0);
        puts_out && !self.text(108, 64).contains(" - WLED ")
    }

    /// Whether an output of this answer takes the universe.
    fn listens_to(&self, universe: u16) -> bool {
        let first = u16::from(self.0[18] & 0x7F) << 8 | u16::from(self.0[19] & 0x0F) << 4;
        let outputs = self.0[174..178].iter().zip(&self.0[190..194]);
        outputs
            .filter(|(kind, _)| **kind & 0x80 > 0)
            .any(|(_, low)| first | u16::from(low & 0x0F) == universe)
    }

    fn gap(&self) -> Duration {
        let rate = self
            .0
            .get(226..228)
            .map_or(0, |rate| u64::from(rate[0]) << 8 | u64::from(rate[1]));
        gap(rate)
    }
}

fn gap(rate: u64) -> Duration {
    ms(1000u64.div_ceil(rate.clamp(DMX_RATE, TOP_RATE)))
}

impl Session {
    /// Zones in a whole universe.
    fn whole(&self) -> usize {
        UNIVERSE / self.channels
    }

    /// One picture: `fill` adds the colours of these zones.
    fn picture(&mut self, out: &mut Out, fill: impl Fn(std::ops::Range<usize>, &mut Vec<u8>)) {
        self.number = self.opening.next().unwrap_or(self.number % 255 + 1);
        for (index, from) in (0..self.zones).step_by(self.whole()).enumerate() {
            let to = (from + self.whole()).min(self.zones);
            let used = (to - from) * self.channels;
            let even = used.next_multiple_of(2);
            let packet = out.packet();
            packet.extend(b"Art-Net\0\x00\x50\x00\x0E");
            packet.extend([self.number, 0]);
            // The universe goes low byte first, the length high byte first.
            packet.extend((self.first + index as u16).to_le_bytes());
            packet.extend((even as u16).to_be_bytes());
            fill(from..to, packet);
            packet.resize(18 + even, 0);
        }
    }
}

impl Driver for ArtNet {
    const CARD: Card = Card {
        brand: "artnet",
        seek: Seek::Ask {
            to: &[To::Broadcast],
            port: PORT,
            bytes: POLL,
        },
        wire: Wire::Udp {
            port: PORT,
            answers_on: Some(PORT),
        },
        // Many take colours and answer no poll.
        answers: false,
        apart: ms(0),
    };
    type Light = Rgbx8;
    type Session = Session;

    fn met(answer: &[u8]) -> Option<Met> {
        Reply::read(answer)
            .filter(Reply::is_a_light)
            .map(|reply| reply.who())
    }

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        let zones = setup.zones_by_hand()?;
        let mut session = Session {
            first: setup.universe.unwrap_or(1),
            zones: usize::from(zones),
            channels: if setup.white.is_some() { 4 } else { 3 },
            number: 0,
            opening: OPENING.into_iter(),
            answers: false,
        };
        let universes = session.zones.div_ceil(session.whole());
        if usize::from(session.first) + universes - 1 > LAST_UNIVERSE {
            return Err(Trouble::NeedsUser(UserStep::SetUniverse));
        }
        let first = session.first;
        let listens = |bytes: &[u8]| Reply::read(bytes).map(|reply| reply.listens_to(first));
        let read = |bytes: &[u8]| {
            let reply = Reply::read(bytes)?;
            Some((reply.who(), reply.gap(), reply.listens_to(first)))
        };
        let (met, gap, hint) = match ask(link, POLL, read) {
            Ok((met, gap, mut found)) => {
                session.answers = true;
                // One with more outputs than fit an answer sends several.
                while !found {
                    match link.hear(ms(300)) {
                        Ok(bytes) => found = listens(&bytes) == Some(true),
                        Err(Trouble::Silent) => break,
                        Err(other) => return Err(other),
                    }
                }
                (Some(met), gap, (!found).then_some(UserStep::SetUniverse))
            }
            // Sent to all the same: the user typed where it is.
            Err(Trouble::Silent) => (None, gap(DMX_RATE), None),
            Err(other) => return Err(other),
        };
        Ok(Look {
            met,
            hint,
            profile: Profile {
                order: setup.order.unwrap_or(Profile::LINEAR.order),
                white_led: setup.white,
                ..Profile::LINEAR
            },
            pace: Pace {
                gap,
                hard: true,
                closest: None,
                refresh: ms(900),
                check: Some(secs(3)),
                in_flight: None,
            },
            ..Look::new(Shape::Chain { zones }, CountFrom::User, session)
        })
    }

    fn frame(session: &mut Session, frame: &Frame<Rgbx8>, out: &mut Out) {
        session.picture(out, |zones, packet| {
            packet.extend(frame.light[zones].iter().flat_map(|light| light.bytes()));
        });
    }

    fn check(_: &mut Session, out: &mut Out) {
        out.push(POLL);
    }

    fn heard(session: &mut Session, heard: &Heard) -> News {
        match heard {
            Heard::Message(bytes) if Reply::read(bytes).is_some() => {
                session.answers = true;
                News::Alive
            }
            _ => News::Noise,
        }
    }

    /// Black, whoever asks: the protocol has no end, and a node repeats its last picture for good.
    fn leave(
        link: &mut dyn Link,
        _: Option<&Before>,
        session: Option<&mut Session>,
        _: End,
    ) -> Outcome<()> {
        let Some(session) = session else {
            return Ok(());
        };
        for _ in 0..3 {
            link.pause(gap(DMX_RATE))?;
            let mut black = Out::default();
            let channels = session.channels;
            session.picture(&mut black, |zones, packet| {
                packet.resize(packet.len() + zones.len() * channels, 0);
            });
            for packet in black.packets() {
                link.send(packet)?;
            }
        }
        if session.answers {
            ask(link, POLL, |bytes| Reply::read(bytes).map(drop))?;
        }
        Ok(())
    }
}
