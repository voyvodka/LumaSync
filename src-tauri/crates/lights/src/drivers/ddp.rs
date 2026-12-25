use std::ops::Range;

use crate::driver::{
    ms, secs, Before, Card, Driver, Duration, End, Frame, Link, Look, Out, Outcome, Pace, Seek,
    Setup, Variant, Wire,
};
use crate::light::{Curve, Profile, Rgbx8};
use crate::shape::{CountFrom, Shape};

/// Any controller that takes DDP and is not WLED, and ESPHome through WLED's realtime format.
/// docs/architecture/light-brands/ddp.md.
pub struct Ddp;

#[derive(Clone, Copy, PartialEq)]
enum Format {
    Ddp,
    /// DRGB, DRGBW and DNRGB, as ESPHome's `wled` effect reads them.
    Realtime,
}

pub struct Session {
    format: Format,
    zones: usize,
    /// Bytes of a pixel.
    channels: usize,
    /// 1 to 15: the protocol has four bits, and 0 means "not used".
    number: u8,
}

/// Colours in a DDP packet: whole pixels of three bytes and of four.
const DDP_DATA: usize = 1440;
/// Red, green and blue, eight bits each; and the same with white.
const RGB: u8 = 0x0B;
const RGBW: u8 = 0x1B;
const REALTIME: u16 = 21324;
/// A pixel each while a picture fits one datagram, and with a start index beyond.
const DRGB_MOST: usize = 490;
const DRGBW_MOST: usize = 367;
const PER_DNRGB: usize = 489;
/// Seconds until ESPHome goes dark. Its Wi-Fi was seen to stall for up to three, and a still picture
/// comes once a second.
const TIMEOUT: u8 = 5;
/// Two bytes without a colour that end the stream: ESPHome goes dark a second later.
const OVER: [u8; 2] = [2, 0];
const GAP: Duration = ms(33);

impl Session {
    /// One picture: `fill` adds the colours of these zones.
    fn picture(&mut self, out: &mut Out, fill: impl Fn(Range<usize>, &mut Vec<u8>)) {
        let (whole, head) = match (self.format, self.channels) {
            (Format::Ddp, channels) => (DDP_DATA / channels, 0),
            (Format::Realtime, 4) => (DRGBW_MOST, 3),
            (Format::Realtime, _) if self.zones <= DRGB_MOST => (DRGB_MOST, 2),
            (Format::Realtime, _) => (PER_DNRGB, 4),
        };
        for from in (0..self.zones).step_by(whole) {
            let to = (from + whole).min(self.zones);
            let packet = out.packet();
            if self.format == Format::Ddp {
                self.number = self.number % 15 + 1;
                // The push flag on the last packet alone: the light shows the picture when it sees it.
                let push = u8::from(to == self.zones);
                let kind = if self.channels == 4 { RGBW } else { RGB };
                packet.extend([0x40 | push, self.number, kind, 1]);
                packet.extend(((from * self.channels) as u32).to_be_bytes());
                packet.extend((((to - from) * self.channels) as u16).to_be_bytes());
            } else {
                packet.extend([head, TIMEOUT]);
                if head == 4 {
                    packet.extend((from as u16).to_be_bytes());
                }
            }
            fill(from..to, packet);
        }
    }
}

impl Driver for Ddp {
    const CARD: Card = Card {
        brand: "ddp",
        seek: Seek::ByHand,
        wire: Wire::udp(4048),
        answers: false,
        apart: ms(0),
    };
    type Light = Rgbx8;
    type Session = Session;

    fn look(_: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        let zones = setup.zones_by_hand()?;
        let format = match setup.variant {
            None => Format::Ddp,
            Some(Variant::Drgb) => Format::Realtime,
        };
        // ESPHome has no format with a start index and white: a longer strip mixes its white.
        let fits = format == Format::Ddp || usize::from(zones) <= DRGBW_MOST;
        let white = setup.white.filter(|_| fits);
        let profile = match format {
            Format::Ddp => Profile::LINEAR,
            // What it does with a value unless told not to.
            Format::Realtime => Profile {
                curve: Curve::Gamma28,
                ..Profile::LINEAR
            },
        };
        let session = Session {
            format,
            zones: usize::from(zones),
            channels: if white.is_some() { 4 } else { 3 },
            number: 0,
        };
        Ok(Look {
            profile: Profile {
                order: setup.order.unwrap_or(profile.order),
                white_led: white,
                ..profile
            },
            pace: Pace {
                gap: GAP,
                hard: false,
                closest: None,
                refresh: secs(1),
                check: None,
                in_flight: None,
            },
            port: (format == Format::Realtime).then_some(REALTIME),
            ..Look::new(Shape::Chain { zones }, CountFrom::User, session)
        })
    }

    fn frame(session: &mut Session, frame: &Frame<Rgbx8>, out: &mut Out) {
        session.picture(out, |zones, packet| {
            packet.extend(frame.light[zones].iter().flat_map(|light| light.bytes()));
        });
    }

    /// Black, whoever asks: DDP has no end, and some lights would hold the last picture for good.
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
            link.pause(GAP)?;
            let mut out = Out::default();
            if session.format == Format::Ddp {
                let channels = session.channels;
                session.picture(&mut out, |zones, packet| {
                    packet.resize(packet.len() + zones.len() * channels, 0);
                });
            } else {
                out.push(OVER);
            }
            for packet in out.packets() {
                link.send(packet)?;
            }
        }
        Ok(())
    }
}
