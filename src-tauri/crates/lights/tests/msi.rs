use lights::driver::*;
use lights::drivers::msi::Msi;
use lights::sim::*;

const ZONES: [usize; 2] = [31, 42];

/// A board with two headers that keeps its settings in memory. It never forgives a write to flash.
struct Board {
    settings: Vec<u8>,
    strips: [Vec<[u8; 3]>; 2],
    /// What the system adds to a report it reads.
    extra: usize,
    /// When the last report was written or read, and the least time between two.
    last: Option<Duration>,
    closest: Duration,
    seen: usize,
}

impl Board {
    fn new() -> Self {
        let mut settings: Vec<u8> = (0..185).map(|at| at as u8).collect();
        settings[0] = 0x52;
        for zone in ZONES {
            settings[zone..zone + 4].copy_from_slice(&[1, 9, 9, 9]);
        }
        // The headers follow the board's own lights, and the last byte is not what may be sent.
        (settings[74], settings[82], settings[184]) = (3, 0x07, 1);
        Self {
            settings,
            strips: [vec![[7; 3]; 240], vec![[7; 3]; 240]],
            extra: 1,
            last: None,
            closest: Duration::MAX,
            seen: 1,
        }
    }

    fn reported(&mut self, now: Duration) {
        if let Some(last) = self.last.replace(now) {
            self.closest = self.closest.min(now - last);
        }
    }

    fn shown(&self, header: usize) -> Vec<[u8; 3]> {
        let zone = &self.settings[ZONES[header]..];
        // Without an effect nothing is sent, and the strip keeps what it last got.
        if zone[0] == 0 {
            return self.strips[header][..40].to_vec();
        }
        if zone[0] != 0x25 {
            return vec![[zone[1], zone[2], zone[3]]; 40];
        }
        let follows = self.settings[82] & (2 << header) > 0;
        if self.settings[74] != 0x25 || follows || zone[4] != 0x29 || zone[8] != 0x80 {
            return vec![[6; 3]; 40];
        }
        assert_eq!(zone[10], [200, 240][header]);
        self.strips[header][..40].to_vec()
    }
}

impl Fake for Board {
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        self.reported(now);
        match (bytes[0], bytes.len()) {
            (0x52, 185) => {
                assert_eq!(bytes[184], 0, "this would go to flash");
                self.settings = bytes.to_vec();
            }
            (0x53, 725) => {
                assert_eq!((bytes[1], bytes[2], bytes[4]), (0x25, 4, 0));
                let strip = &mut self.strips[usize::from(bytes[3])];
                for (led, rgb) in strip.iter_mut().zip(bytes[5..].chunks(3)) {
                    led.copy_from_slice(rgb);
                }
            }
            other => panic!("{other:x?} is not known to be safe"),
        }
        vec![]
    }
    fn feature(&mut self, now: Duration, id: u8, len: usize) -> Option<Vec<u8>> {
        self.reported(now);
        assert_eq!((id, len), (0x52, 186));
        let mut answer = self.settings.clone();
        answer.resize(answer.len() + self.extra, 0);
        Some(answer)
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        self.shown(self.seen)
    }
    /// Without the byte that is an order, not a setting.
    fn memory(&self) -> String {
        format!("{:?}", &self.settings[..184])
    }
    fn user_sets(&mut self, which: u8) {
        let zone = &mut self.settings[ZONES[self.seen]..];
        zone[..4].copy_from_slice(&[[1, 1, 2, 3], [4, 4, 5, 6], [0; 4]][usize::from(which)]);
        self.settings[74] = 3;
        if which == 2 {
            self.strips[self.seen].fill([0; 3]);
        }
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

fn board(vid: u16, pid: u16, serial: Option<&str>) -> Option<UsbDevice> {
    let serial = serial.map(str::to_owned);
    Some(UsbDevice { vid, pid, serial })
}

fn header(part: u16, zones: u16) -> Setup {
    Setup {
        part,
        usb: board(0x1462, 0x7D90, None),
        zones: Some(zones),
        ..Setup::default()
    }
}

#[test]
fn it_conforms() {
    conform::<Msi, _>(Board::new, &header(1, 40));
    let without_the_extra_byte = || Board {
        extra: 0,
        ..Board::new()
    };
    conform::<Msi, _>(without_the_extra_byte, &header(1, 40));
}

/// `hyperion.ng`, `test/TestUsbRgb.cpp`: two LEDs on the first header.
#[test]
fn a_frame_is_the_published_one() {
    let colours = [[200, 150, 100], [1, 2, 3]];
    let sent = first_frame::<Msi, _>(Board::new(), &header(0, 2), &colours, 1.0);
    let mut expected = vec![0x53, 0x25, 4, 0, 0, 200, 150, 100, 1, 2, 3];
    expected.resize(725, 0);
    assert_eq!(sent, [expected]);
}

/// What was on disk may have the order in it, from another version or a damaged file.
#[test]
fn a_saved_order_to_write_flash_is_not_sent() {
    let mut world = World::new(Board::new());
    let look = Msi::look(&mut world, &header(1, 40)).unwrap();
    let mut before = look.before.unwrap();
    let text = before.0["settings"].as_str().unwrap();
    assert!(text.ends_with('='), "185 bytes: {text}");
    let flash = format!("{}AE=", &text[..text.len() - 3]);
    before.0["settings"] = flash.into();
    // The board itself refuses to be sent a 1 there.
    Msi::leave(&mut world, Some(&before), None, End::PutBack).unwrap();
}
