use lights::driver::*;
use lights::drivers::gigabyte::Gigabyte;
use lights::sim::*;

/// A strip that wants green, red, blue on every header; each effect is one colour.
#[derive(Clone)]
struct Header {
    effect: [u8; 3],
    /// What was last written to the strip, as red, green, blue, white by place on the wire.
    wire: Vec<u8>,
}

struct Board {
    name: &'static [u8],
    headers: Vec<Header>,
    counts: [u8; 3],
    effects_off: u8,
    /// How often the effects were switched.
    switches: usize,
    /// When the effects were last switched, and the colour reports that came before that was done.
    switched: Option<Duration>,
    early: usize,
    /// A HID LampArray, which Windows lights.
    windows: bool,
    asked: u8,
    /// How many LEDs the strip has, and whether each takes four bytes.
    leds: usize,
    white: bool,
    /// The header `shows` and `memory` are about.
    seen: usize,
}

const COLOURS: [u8; 4] = [0x58, 0x59, 0x62, 0x63];
const EFFECT: [u8; 4] = [0x01, 0x02, 0x08, 0x10];
const LENGTHS: [usize; 5] = [32, 64, 256, 512, 1024];

impl Board {
    fn new() -> Self {
        Self {
            name: b"IT5702-GIGABYTE V1.0.10.0",
            headers: vec![
                Header {
                    effect: [9; 3],
                    wire: vec![7; 4096],
                };
                2
            ],
            counts: [0x22, 0x44, 0],
            effects_off: 0,
            switches: 0,
            switched: None,
            early: 0,
            windows: false,
            asked: 0,
            leds: 40,
            white: false,
            seen: 1,
        }
    }

    fn with_four_headers() -> Self {
        let mut board = Self::new();
        board.headers = vec![board.headers[0].clone(); 4];
        board
    }

    /// A strip keeps what it was last sent, by an effect or by Windows too.
    fn paint(&mut self) {
        for header in 0..self.headers.len() {
            let is_ours = !self.windows && self.effects_off & EFFECT[header] > 0;
            if !is_ours {
                let [r, g, b] = self.shown(header)[0];
                let led = [g, r, b, 0];
                let each = if self.white { 4 } else { 3 };
                for bytes in self.headers[header].wire.chunks_mut(each) {
                    bytes.copy_from_slice(&led[..bytes.len()]);
                }
            }
        }
    }

    fn shown(&self, header: usize) -> Vec<[u8; 3]> {
        let one = &self.headers[header];
        if self.windows {
            return vec![[8; 3]; self.leds];
        }
        if self.effects_off & EFFECT[header] == 0 {
            return vec![one.effect; self.leds];
        }
        let code = self.counts[header / 2] >> (4 * (header % 2)) & 0x0F;
        let fed = 3 * LENGTHS[usize::from(code)];
        let each = if self.white { 4 } else { 3 };
        (0..self.leds)
            .map(
                |led| match one.wire[..fed].get(each * led..each * (led + 1)) {
                    Some(&[g, r, b]) => [r, g, b],
                    Some(&[g, r, b, w]) => [r + w, g + w, b + w],
                    _ => [6; 3],
                },
            )
            .collect()
    }
}

impl Fake for Board {
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        assert_eq!((bytes.len(), bytes[0]), (64, 0xCC));
        self.paint();
        match bytes[1] {
            0x60 | 0x61 => self.asked = bytes[1],
            0x34 => self.counts = [bytes[2], bytes[3], bytes[4]],
            0x32 => {
                (self.effects_off, self.switched) = (bytes[2], Some(now));
                self.switches += 1;
            }
            0x28 => assert_eq!(
                bytes[2..4],
                [0xFF, if self.headers.len() > 2 { 7 } else { 0 }]
            ),
            0x48 => self.windows = bytes[2] > 0,
            kind => {
                let header = COLOURS.iter().position(|colours| *colours == kind);
                let header = header.unwrap_or_else(|| panic!("{kind:#x} is not known to be safe"));
                let first = usize::from(u16::from_le_bytes([bytes[2], bytes[3]]));
                let len = usize::from(bytes[4]);
                assert!(len <= 57 && len % 3 == 0 && first % 3 == 0, "whole LEDs");
                if self.switched.is_some_and(|at| now < at + ms(50)) {
                    self.early += 1;
                    return vec![];
                }
                self.headers[header].wire[first..first + len].copy_from_slice(&bytes[5..5 + len]);
            }
        }
        vec![]
    }
    fn feature(&mut self, _: Duration, id: u8, len: usize) -> Option<Vec<u8>> {
        assert_eq!((id, len), (0xCC, 64));
        let mut answer = vec![0; 64];
        answer[0] = 0xCC;
        let grb = [2, 0, 1, 0];
        if self.asked == 0x61 {
            answer[4..8].copy_from_slice(&grb);
            // Header 4 was never calibrated.
            answer[8..12].copy_from_slice(&[0xFF; 4]);
        } else {
            answer[8..11].copy_from_slice(&self.counts);
            answer[11] = 0x02;
            answer[12..12 + self.name.len()].copy_from_slice(self.name);
            answer[44..48].copy_from_slice(&grb);
            answer[48..52].copy_from_slice(&grb);
        }
        Some(answer)
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        self.shown(self.seen)
    }
    fn memory(&self) -> String {
        let effect = self.headers[self.seen].effect;
        format!("{effect:?} {:x?} {}", self.counts, self.windows)
    }
    /// The vendor's program sets an effect and lets the chip run it.
    fn user_sets(&mut self, which: u8) {
        self.headers[self.seen].effect = [[1, 2, 3], [4, 5, 6], [0; 3]][usize::from(which)];
        self.effects_off = 0;
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

fn header(part: u16, zones: u16) -> Setup {
    Setup {
        part,
        zones: Some(zones),
        ..Setup::default()
    }
}

/// Of the one chip with four.
fn of_four(part: u16) -> Setup {
    let usb = UsbDevice {
        vid: 0x048D,
        pid: 0x5711,
        serial: None,
    };
    Setup {
        usb: Some(usb),
        ..header(part, 40)
    }
}

fn padded(bytes: &[u8]) -> Vec<u8> {
    let mut report = bytes.to_vec();
    report.resize(64, 0);
    report
}

#[test]
fn it_conforms() {
    conform::<Gigabyte, _>(Board::new, &header(1, 40));
    let last_of_four = || {
        let mut board = Board::with_four_headers();
        board.seen = 3;
        board
    };
    conform::<Gigabyte, _>(last_of_four, &of_four(3));
}

/// `hyperion.ng`, `test/TestUsbRgb.cpp`: a ramp of 40 LEDs on D_LED2 of an IT5702 whose strip is wired
/// red, green, blue. Its LED n is n, n + 100, n + 200.
#[test]
fn a_frame_is_the_published_one() {
    let ramp: Vec<[u8; 3]> = (0..40).map(|n| [n, n + 100, n + 200]).collect();
    let setup = Setup {
        order: Some([0, 1, 2]),
        ..header(1, 40)
    };
    let sent = first_frame::<Gigabyte, _>(Board::new(), &setup, &ramp, 1.0);
    assert_eq!(sent.len(), 3);
    assert_eq!(sent[0][..8], [0xCC, 0x59, 0, 0, 57, 0, 100, 200]);
    assert_eq!(sent[1][..8], [0xCC, 0x59, 57, 0, 57, 19, 119, 219]);
    let last = [0xCC, 0x59, 114, 0, 6, 38, 138, 238, 39, 139, 239];
    assert_eq!(sent[2], padded(&last));
}
