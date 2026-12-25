use lights::driver::*;
use lights::drivers::gigabyte::Gigabyte;
use lights::rounding::NEUTRAL;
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

#[test]
fn a_board_names_its_headers() {
    let names = |board: Board, setup: &Setup| {
        let parts = Gigabyte::parts(&mut World::new(board), setup).unwrap();
        let names = parts.into_iter().map(|part| part.name.unwrap());
        names.collect::<Vec<_>>().join(" ")
    };
    assert_eq!(names(Board::new(), &header(0, 40)), "D_LED1 D_LED2");
    let four = names(Board::with_four_headers(), &of_four(0));
    assert_eq!(four, "D_LED1 D_LED2 D_LED3 D_LED4");
    let look = Gigabyte::look(&mut World::new(Board::new()), &header(2, 40));
    assert_eq!(look.err(), Some(Trouble::Unsupported));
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

/// Green first, as the board says it, and two bytes for how far along the strip.
#[test]
fn the_board_says_which_colour_goes_first() {
    let colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
    let sent = first_frame::<Gigabyte, _>(Board::new(), &header(0, 3), &colours, 1.0);
    let expected = [0xCC, 0x58, 0, 0, 9, 0, 255, 0, 255, 0, 0, 0, 0, 255];
    assert_eq!(sent, [padded(&expected)]);

    let sent = first_frame::<Gigabyte, _>(Board::new(), &header(0, 300), &[[0; 3]; 300], 1.0);
    assert_eq!(sent.len(), 16);
    assert_eq!(sent[15][..5], [0xCC, 0x58, 0x57, 0x03, 45], "from byte 855");
}

/// The same source: what is sent before the first colours, and that the other header's length stays.
#[test]
fn only_the_length_of_its_own_header_changes() {
    for (part, zones, counts) in [
        (1, 40, [0x12, 0x44, 0]),
        (0, 300, [0x23, 0x44, 0]),
        (0, 32, [0x20, 0x44, 0]),
    ] {
        let mut world = World::new(Board::new());
        open::<Gigabyte, _>(&mut world, &header(part, zones)).unwrap();
        assert_eq!(world.fake.counts, counts, "{zones} LEDs on header {part}");
    }
}

#[test]
fn a_strip_with_white_leds_takes_four_bytes() {
    let mut board = Board::new();
    (board.white, board.leds) = (true, 50);
    let setup = Setup {
        white: Some(NEUTRAL),
        ..header(1, 50)
    };
    let mut world = World::new(board);
    let mut opened = open::<Gigabyte, _>(&mut world, &setup).unwrap();
    assert_eq!(world.fake.counts[0], 0x22, "200 bytes are 67 LEDs of three");
    let (light, bytes) = picture(50, 0);
    world.stream(&mut opened.lane, ms(100), |_| Some(light.clone()));
    assert_eq!(world.fake.shows(), bytes);

    let most = Setup {
        white: Some(NEUTRAL),
        ..header(1, 769)
    };
    let look = Gigabyte::look(&mut world, &most);
    let count = Some(Trouble::NeedsUser(UserStep::SetZoneCount));
    assert_eq!(look.err(), count, "768 at most");
}

#[test]
fn leds_behind_the_layout_are_dark() {
    let mut board = Board::new();
    board.leds = 60;
    let mut world = World::new(board);
    let mut opened = open::<Gigabyte, _>(&mut world, &header(1, 40)).unwrap();
    world.stream(&mut opened.lane, ms(100), |_| {
        Some(vec![[1.0, 0.0, 0.0]; 40])
    });
    assert_eq!(world.fake.shows()[..40], [[255, 0, 0]; 40]);
    assert_eq!(world.fake.shows()[40..], [[0; 3]; 20]);
}

const EFFECT_COLOUR: [[u8; 3]; 40] = [[9; 3]; 40];

/// The switch for the effects is one for the whole board. A header nobody lights keeps its effect: there
/// may be a fan on it.
#[test]
fn two_headers_share_a_board_and_never_mix() {
    let mut world = World::new(Board::with_four_headers());
    let mut first = open::<Gigabyte, _>(&mut world, &of_four(0)).unwrap();
    let red = |_| Some(vec![[1.0, 0.0, 0.0]; 40]);
    let blue = |_| Some(vec![[0.0, 0.0, 1.0]; 40]);
    world.stream(&mut first.lane, secs(3), red);
    for header in 1..4 {
        assert_eq!(world.fake.shown(header), EFFECT_COLOUR, "header {header}");
    }
    assert_eq!(world.fake.effects_off, 0x01);
    let mut second = open::<Gigabyte, _>(&mut world, &of_four(1)).unwrap();
    assert_eq!(world.fake.shown(0), [[255, 0, 0]; 40], "no flash");
    world.stream(&mut second.lane, ms(100), blue);
    world.stream(&mut first.lane, secs(3), red);
    assert_eq!(world.fake.shown(0), [[255, 0, 0]; 40]);
    assert_eq!(world.fake.shown(1), [[0, 0, 255]; 40]);
    assert_eq!(world.fake.effects_off, 0x03);

    close(&mut world, first, End::PutBack).unwrap();
    assert_eq!(world.fake.shown(0), EFFECT_COLOUR);
    assert_eq!(world.fake.shown(1), [[0, 0, 255]; 40], "not for a moment");
    world.stream(&mut second.lane, secs(3), blue);
    assert_eq!(world.fake.effects_off, 0x02);
    close(&mut world, second, End::PutBack).unwrap();
    for header in 0..4 {
        assert_eq!(world.fake.shown(header), EFFECT_COLOUR);
    }
    assert_eq!(world.fake.counts, [0x22, 0x44, 0]);
}

/// Each header says the switch by itself, and the chip loses what any of them sends right after it.
#[test]
fn a_switch_holds_back_the_other_header_too() {
    let mut world = World::new(Board::new());
    let mut lights = [0, 1].map(|part| open::<Gigabyte, _>(&mut world, &header(part, 40)).unwrap());
    let film = |header, now: Duration| picture(40, header + (now.as_millis() / 16) as usize).0;
    let [first, second] = &mut lights;
    world.stream_all([first, second], secs(9), film);
    assert_eq!(world.fake.early, 0);
}

/// Every switch stops the whole cable for 50 ms, so one header speaks for all of them. When it goes, another
/// one does.
#[test]
fn the_switch_is_said_once_for_all_headers() {
    let mut world = World::new(Board::with_four_headers());
    let mut lights =
        [0, 1, 2, 3].map(|part| open::<Gigabyte, _>(&mut world, &of_four(part)).unwrap());
    let film = |header, now: Duration| picture(40, header + (now.as_millis() / 40) as usize).0;
    world.fake.switches = 0;
    world.stream_all(lights.each_mut(), secs(20), film);
    assert!(
        (9..=10).contains(&world.fake.switches),
        "{}",
        world.fake.switches
    );

    let [first, mut second, third, fourth] = lights;
    close(&mut world, first, End::Dark).unwrap();
    drop((third, fourth));
    // The vendor's program switches the effects on again.
    (world.fake.effects_off, world.fake.switches) = (0, 0);
    world.stream_all([&mut second], secs(20), film);
    assert!(
        (9..=10).contains(&world.fake.switches),
        "{}",
        world.fake.switches
    );
    assert_eq!(world.fake.effects_off, 0x1B);
}

/// The app ended with one header switched off, and starts again. The chip cannot say which effects are off,
/// so the header is known from what the app has kept on disk.
#[test]
fn a_header_that_is_off_stays_off_after_the_app_was_started_again() {
    let mut world = World::new(Board::new());
    let lights = [0, 1].map(|part| {
        let mut light = open::<Gigabyte, _>(&mut world, &header(part, 300)).unwrap();
        world.stream(&mut light.lane, ms(100), |_| Some(vec![[1.0; 3]; 300]));
        light
    });
    let [first, second] = lights;
    close(&mut world, first, End::PutBack).unwrap();
    close(&mut world, second, End::Dark).unwrap();
    let kept = std::mem::take(&mut world.held);
    assert_eq!(kept.len(), 1);
    assert!(!kept[0].lit);

    let text = kept[0].before.as_ref().unwrap().0.to_string();
    world.held = vec![Held {
        part: 1,
        lit: false,
        before: Some(Before(serde_json::from_str(&text).unwrap())),
    }];
    let mut first = open::<Gigabyte, _>(&mut world, &header(0, 40)).unwrap();
    world.stream(&mut first.lane, secs(5), |_| Some(vec![[1.0; 3]; 40]));
    assert_eq!(world.fake.shown(1), [[0; 3]; 40], "it was switched off");
    close(&mut world, first, End::PutBack).unwrap();
    assert_eq!(world.fake.shown(1), [[0; 3]; 40], "and stays off");

    let second = open::<Gigabyte, _>(&mut world, &header(1, 40)).unwrap();
    close(&mut world, second, End::PutBack).unwrap();
    assert_eq!(world.fake.shown(1), EFFECT_COLOUR);
    assert_eq!(world.fake.counts, [0x22, 0x44, 0], "the board's own count");
}

/// An Off keeps the header, so what the board had is known when the light starts again. The other one
/// comes and goes in between and wakes nothing.
#[test]
fn what_the_board_had_outlives_an_off() {
    let mut world = World::new(Board::new());
    let light = open::<Gigabyte, _>(&mut world, &header(0, 300)).unwrap();
    close(&mut world, light, End::Dark).unwrap();
    let other = open::<Gigabyte, _>(&mut world, &header(1, 40)).unwrap();
    close(&mut world, other, End::PutBack).unwrap();
    assert_eq!(world.fake.shown(0), [[0; 3]; 40], "it was switched off");
    assert_eq!(world.fake.shown(1), EFFECT_COLOUR);

    let light = open::<Gigabyte, _>(&mut world, &header(0, 300)).unwrap();
    close(&mut world, light, End::PutBack).unwrap();
    assert_eq!(world.fake.shown(0), EFFECT_COLOUR);
    assert_eq!(world.fake.counts, [0x22, 0x44, 0]);
}

/// Whichever is switched off last, the switch it sends is the one of the whole board.
#[test]
fn an_off_starts_no_effect_on_a_header_that_is_off() {
    for first_goes_first in [false, true] {
        let mut world = World::new(Board::new());
        let mut lights = [0, 1].map(|part| {
            let mut light = open::<Gigabyte, _>(&mut world, &header(part, 40)).unwrap();
            world.stream(&mut light.lane, ms(100), |_| Some(vec![[1.0; 3]; 40]));
            light
        });
        if !first_goes_first {
            lights.reverse();
        }
        for light in lights {
            close(&mut world, light, End::Dark).unwrap();
        }
        for header in 0..2 {
            assert_eq!(world.fake.shown(header), [[0; 3]; 40], "header {header}");
        }
    }
}

/// The chip needs its time for the switch that is said again and again.
#[test]
fn no_picture_comes_while_the_effects_are_switched() {
    for zones in [40, 600, 1000] {
        let mut board = Board::new();
        board.leds = 1;
        let mut world = World::new(board);
        let mut light = open::<Gigabyte, _>(&mut world, &header(1, zones)).unwrap();
        // What a report takes on USB.
        world.apart = ms(1);
        let film = |now: Duration| Some(picture(zones.into(), (now.as_millis() / 8) as usize).0);
        world.stream(&mut light.lane, secs(9), film);
        assert_eq!(world.fake.early, 0, "{zones} LEDs");
        let blue = vec![[0.0, 0.0, 0.01]; zones.into()];
        world.stream(&mut light.lane, ms(200), |_| Some(blue.clone()));
        assert_eq!(world.fake.shows(), [[0, 0, 3]], "{zones} LEDs");
    }
}

/// Windows lights the board as a LampArray: it is taken through the vendor's own command, and given
/// back.
#[test]
fn windows_gets_the_board_back() {
    let mut board = Board::new();
    board.windows = true;
    let setup = Setup {
        system_lights_it: true,
        ..header(1, 40)
    };
    let mut world = World::new(board);
    let mut light = open::<Gigabyte, _>(&mut world, &setup).unwrap();
    world.stream(&mut light.lane, ms(100), |_| {
        Some(vec![[1.0, 0.0, 0.0]; 40])
    });
    assert_eq!(world.fake.shows(), [[255, 0, 0]; 40]);
    close(&mut world, light, End::PutBack).unwrap();
    assert!(world.fake.windows);
}

/// Windows would paint all of the board, so it gets it back from the last one to leave. Another program
/// that gives it back is noticed by nobody, and undone.
#[test]
fn windows_waits_for_the_last_header() {
    let mut board = Board::new();
    board.windows = true;
    let mut world = World::new(board);
    let open = |world: &mut World<Board>, part| {
        let setup = Setup {
            system_lights_it: true,
            ..header(part, 40)
        };
        open::<Gigabyte, _>(world, &setup).unwrap()
    };
    let first = open(&mut world, 0);
    let mut second = open(&mut world, 1);
    let red = |_| Some(vec![[1.0, 0.0, 0.0]; 40]);
    world.stream(&mut second.lane, ms(100), red);
    close(&mut world, first, End::PutBack).unwrap();
    assert!(!world.fake.windows);
    assert_eq!(world.fake.shown(1), [[255, 0, 0]; 40]);
    world.fake.windows = true;
    world.stream(&mut second.lane, secs(4), red);
    assert_eq!(world.fake.shown(1), [[255, 0, 0]; 40]);
    close(&mut world, second, End::PutBack).unwrap();
    assert!(world.fake.windows);
}

/// 1 mA an LED that is dark, 60 more at full white, and what a header can carry: for every length, because each
/// value is rounded.
#[test]
fn full_white_stays_within_the_boards_current() {
    for zones in 1..=1024 {
        let white = vec![[255; 3]; usize::from(zones)];
        let sent = first_frame::<Gigabyte, _>(Board::new(), &header(0, zones), &white, 1.0);
        let light: u32 = sent
            .iter()
            .flat_map(|report| &report[5..5 + usize::from(report[4])])
            .map(|value| u32::from(*value))
            .sum();
        let milliamps = f64::from(light) * 20.0 / 255.0 + f64::from(zones);
        assert!(milliamps <= 2500.0, "{zones} LEDs: {milliamps} mA");
    }
}
