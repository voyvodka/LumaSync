use super::robobloq::{numbered, short, Info, Session, INFO, LONGEST};
use crate::driver::{
    ask_numbered, ms, secs, Before, Card, Driver, End, Frame, Link, Look, Met, Out, Outcome, Pace,
    Seek, Setup, Trouble, Usb, Wire,
};
use crate::kit::wire_time;
use crate::light::{Profile, Rgb8};
use crate::shape::Shape;

/// The Robobloq strips whose controller is a serial port. The messages are those of
/// [`super::robobloq`]. docs/architecture/light-brands/robobloq_serial.md.
pub struct RobobloqSerial;

const BAUD: u32 = 115_200;
const ANSWER: usize = 24;

/// Neither its length byte nor its last byte can be trusted: the one says 13 for 25 bytes, the other is
/// no sum.
fn info(link: &mut dyn Link) -> Outcome<Vec<u8>> {
    ask_numbered(
        link,
        |number| short(numbered(number), INFO, &[]),
        |heard, number| {
            let is_ours = |answer: &&[u8]| {
                answer.starts_with(b"RB") && answer[3..5] == [numbered(number), INFO]
            };
            heard.windows(ANSWER).find(is_ours).map(<[u8]>::to_vec)
        },
    )
}

impl Driver for RobobloqSerial {
    const CARD: Card = Card {
        brand: "robobloq_serial",
        // A KVM adapter that types on another computer has the same id.
        seek: Seek::Serial(&[Usb {
            vid: 0x1A86,
            pid: 0xFE0C,
            dtr: true,
            product: Some("WSB Serial"),
        }]),
        wire: Wire::Serial { baud: BAUD },
        answers: true,
        apart: ms(0),
    };
    type Light = Rgb8;
    type Session = Session;

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        // A wrong count can hang it and nothing in the answer proves it, so it has to be said twice.
        let (first, second) = (info(link)?, info(link)?);
        if first[5..] != second[5..] {
            return Err(Trouble::Garbled("info"));
        }
        let info = Info::read(&first)?;
        let (zones, count_from) = setup.zones_or(info.count.into());
        Ok(Look {
            met: Some(Met {
                identity: Some(info.identity.clone()),
                ..Met::default()
            }),
            profile: Profile::LINEAR,
            pace: Pace {
                gap: wire_time(LONGEST, setup.baud.unwrap_or(BAUD)).max(ms(33)),
                hard: true,
                closest: None,
                refresh: secs(1),
                check: None,
                in_flight: None,
            },
            ..Look::new(Shape::Chain { zones }, count_from, Session::new(&info))
        })
    }

    fn frame(session: &mut Session, frame: &Frame<Rgb8>, out: &mut Out) {
        out.push(session.message(frame.light));
    }

    /// Closing the port drops what it has not read yet, and it says nothing to a frame. An answer to a
    /// question shows that it has read the black picture before it.
    fn leave(
        link: &mut dyn Link,
        _: Option<&Before>,
        _: Option<&mut Session>,
        end: End,
    ) -> Outcome<()> {
        if end == End::Dark {
            info(link)?;
        }
        Ok(())
    }
}
