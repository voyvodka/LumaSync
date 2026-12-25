use std::array::IntoIter;

use crate::driver::{
    ms, Before, Card, Driver, Duration, End, Frame, Link, Look, Out, Outcome, Pace, Seek, Setup,
    Trouble, UserStep, Wire,
};
use crate::light::{Profile, Rgbx8};
use crate::shape::{CountFrom, Shape};

/// ANSI E1.31: one light over as many universes as it needs.
/// docs/architecture/light-brands/sacn.md.
pub struct Sacn;

pub struct Session {
    me: [u8; 16],
    first: u16,
    zones: usize,
    /// Bytes of a pixel.
    channels: usize,
    universes: usize,
    /// Each universe gets one packet of each picture, so one count is the count of each.
    number: u8,
    opening: IntoIter<u8, 3>,
}

/// Channels of a universe. A pixel is never split over two.
pub(super) const UNIVERSE: usize = 512;
const LAST_UNIVERSE: usize = 63_999;
const PRIORITY: u8 = 100;
const LIVE: u8 = 0;
const ENDED: u8 = 0x40;
const GAP: Duration = ms(23);
/// The counts of a session's first three pictures. A receiver may remember the last session's count and
/// drop what is a little behind it; one of three this far apart never is, whatever that count was.
pub(super) const OPENING: [u8; 3] = [1, 86, 171];

impl Session {
    /// Zones in a whole universe.
    fn whole(&self) -> usize {
        UNIVERSE / self.channels
    }

    fn count(&mut self) {
        self.number = self.opening.next().unwrap_or(self.number.wrapping_add(1));
    }

    fn packet(&self, index: usize, options: u8, dmx: &[u8], out: &mut Vec<u8>) {
        let whole = 126 + dmx.len();
        let length = |from: usize| (0x7000 | (whole - from) as u16).to_be_bytes();
        out.extend([0, 0x10, 0, 0]);
        out.extend(b"ASC-E1.17\0\0\0");
        out.extend(length(16));
        out.extend([0, 0, 0, 4]);
        out.extend(self.me);
        out.extend(length(38));
        out.extend([0, 0, 0, 2]);
        out.extend(b"LumaSync");
        out.resize(108, 0);
        out.extend([PRIORITY, 0, 0, self.number, options]);
        out.extend((self.first + index as u16).to_be_bytes());
        out.extend(length(115));
        out.extend([2, 0xA1, 0, 0, 0, 1]);
        out.extend((dmx.len() as u16 + 1).to_be_bytes());
        out.push(0);
        out.extend(dmx);
    }

    /// Black, or that the source has ended. That has no colours: a receiver that does not know the bit
    /// would show them.
    fn say_three_times(&mut self, link: &mut dyn Link, options: u8) -> Outcome<()> {
        for _ in 0..3 {
            link.pause(GAP)?;
            self.count();
            for index in 0..self.universes {
                let zones = (self.zones - index * self.whole()).min(self.whole());
                let used = if options == LIVE {
                    zones * self.channels
                } else {
                    0
                };
                let mut packet = Vec::new();
                self.packet(index, options, &[0; UNIVERSE][..used], &mut packet);
                link.send(&packet)?;
            }
        }
        Ok(())
    }
}

impl Driver for Sacn {
    const CARD: Card = Card {
        brand: "sacn",
        seek: Seek::ByHand,
        wire: Wire::udp(5568),
        answers: false,
        apart: ms(0),
    };
    type Light = Rgbx8;
    type Session = Session;

    fn look(_: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        let zones = setup.zones_by_hand()?;
        let channels = if setup.white.is_some() { 4 } else { 3 };
        let mut session = Session {
            me: setup.me,
            first: setup.universe.unwrap_or(1),
            zones: usize::from(zones),
            channels,
            universes: 0,
            number: 0,
            opening: OPENING.into_iter(),
        };
        session.universes = session.zones.div_ceil(session.whole());
        let last = usize::from(session.first) + session.universes - 1;
        if session.first == 0 || last > LAST_UNIVERSE {
            return Err(Trouble::NeedsUser(UserStep::SetUniverse));
        }
        Ok(Look {
            profile: Profile {
                order: setup.order.unwrap_or(Profile::LINEAR.order),
                white_led: setup.white,
                ..Profile::LINEAR
            },
            pace: Pace {
                gap: GAP,
                hard: true,
                closest: None,
                refresh: ms(900),
                check: None,
                in_flight: None,
            },
            ..Look::new(Shape::Chain { zones }, CountFrom::User, session)
        })
    }

    fn frame(session: &mut Session, frame: &Frame<Rgbx8>, out: &mut Out) {
        session.count();
        for (index, part) in frame.light.chunks(session.whole()).enumerate() {
            let mut dmx = [0; UNIVERSE];
            for (to, light) in dmx.chunks_mut(session.channels).zip(part) {
                to.copy_from_slice(light.bytes());
            }
            let used = part.len() * session.channels;
            session.packet(index, LIVE, &dmx[..used], out.packet());
        }
    }

    /// Black goes before the end when the light is only given back: a receiver that does not know the
    /// bit, and many that do, would hold our last picture for good.
    fn leave(
        link: &mut dyn Link,
        _: Option<&Before>,
        session: Option<&mut Session>,
        end: End,
    ) -> Outcome<()> {
        let Some(session) = session else {
            return Ok(());
        };
        if end == End::PutBack {
            session.say_three_times(link, LIVE)?;
        }
        session.say_three_times(link, ENDED)
    }
}
