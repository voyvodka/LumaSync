use lights::driver::*;
use lights::drivers::asus::Asus;
use lights::sim::*;

/// A board with its own light on the first five channels, and two headers on 5 and 6.
struct Board {
    asked: u8,
    /// Older firmware does not say what its channels feed; some answers the choice as well.
    says: bool,
    echoes: bool,
    firmware: &'static [u8],
    direct: Vec<u8>,
    lit: [Vec<[u8; 3]>; 2],
    next: [Vec<[u8; 3]>; 2],
}

const LONGEST: usize = 300;

impl Board {
    fn new() -> Self {
        let dark = || vec![[0; 3]; LONGEST];
        Self {
            asked: 0,
            says: true,
            echoes: false,
            firmware: b"AULA3-AR42-0222",
            direct: vec![],
            lit: [dark(), dark()],
            next: [dark(), dark()],
        }
    }
}

impl Fake for Board {
    fn hear(&mut self, _: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        assert_eq!((bytes.len(), bytes[0]), (65, 0xEC));
        let mut answer = vec![0; 65];
        answer[0] = 0xEC;
        match bytes[1] {
            0xB0 => {
                (answer[1], answer[6], answer[31]) = (0x30, 2, 5);
                return vec![answer];
            }
            0x82 => {
                answer[1] = 0x02;
                answer[2..2 + self.firmware.len()].copy_from_slice(self.firmware);
                return vec![answer];
            }
            0x31 => {
                self.asked = bytes[2];
                if self.echoes {
                    (answer[1], answer[2]) = (0x31, self.asked);
                    return vec![answer];
                }
            }
            0xB1 if self.says => {
                (answer[1], answer[2]) = (0x31, self.asked);
                answer[3] = match self.asked {
                    0..=4 => 0x10 + self.asked,
                    5 => 0x20,
                    6 => 0x21,
                    _ => 0,
                };
                return vec![answer];
            }
            0x35 => self.direct.push(bytes[2]),
            0x38 | 0x52 | 0xB1 => {}
            0x40 => {
                let far = if bytes[2] & 0x10 > 0 { 256 } else { 0 };
                let header = usize::from(bytes[2] & 0x0F);
                let first = far + usize::from(bytes[3]);
                for led in 0..usize::from(bytes[4]) {
                    let rgb = &bytes[5 + 3 * led..8 + 3 * led];
                    self.next[header][first + led] = [rgb[0], rgb[1], rgb[2]];
                }
                if bytes[2] & 0x80 > 0 {
                    self.lit[header] = self.next[header].clone();
                }
            }
            other => panic!("{other:#x}"),
        }
        vec![]
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        self.lit[1][..40].to_vec()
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

#[test]
fn it_conforms() {
    conform::<Asus, _>(Board::new, &header(1, 40));
}

#[test]
fn two_headers_share_a_board_and_never_mix() {
    let mut world = World::new(Board::new());
    let parts = Asus::parts(&mut world, &Setup::default()).unwrap();
    assert_eq!(
        parts.iter().map(|part| part.part).collect::<Vec<_>>(),
        [0, 1]
    );
    let mut first = open::<Asus, _>(&mut world, &header(0, 40)).unwrap();
    let mut second = open::<Asus, _>(&mut world, &header(1, 40)).unwrap();
    world.stream(&mut first.lane, ms(100), |_| {
        Some(vec![[1.0, 0.0, 0.0]; 40])
    });
    world.stream(&mut second.lane, ms(100), |_| {
        Some(vec![[0.0, 0.0, 1.0]; 40])
    });
    assert_eq!(world.fake.direct, [5, 6], "asked, not guessed");
    let ends = (world.fake.lit[0][39], world.fake.lit[1][39]);
    assert_eq!(ends, ([255, 0, 0], [0, 0, 255]));
}

/// The channels `hyperion.ng` finds in `test/TestUsbRgb.cpp` for its second header.
#[test]
fn an_older_board_is_guessed_as_before() {
    for (firmware, channel) in [(b"AULA3-6K75-0207", 2), (b"AULA3-AR32-0218", 1)] {
        let mut board = Board::new();
        (board.says, board.firmware) = (false, firmware);
        let mut world = World::new(board);
        open::<Asus, _>(&mut world, &header(1, 40)).unwrap();
        assert_eq!(world.fake.direct, [channel]);
    }
}

#[test]
fn an_answer_to_the_choice_is_not_the_one_asked_for() {
    let mut board = Board::new();
    board.echoes = true;
    let mut world = World::new(board);
    open::<Asus, _>(&mut world, &header(1, 40)).unwrap();
    assert_eq!(world.fake.direct, [6]);
}

#[test]
fn a_header_gets_the_published_report() {
    let colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
    let sent = first_frame::<Asus, _>(Board::new(), &header(0, 3), &colours, 1.0);
    let mut expected = vec![0xEC, 0x40, 0x80, 0, 3, 255, 0, 0, 0, 255, 0, 0, 0, 255];
    expected.resize(65, 0);
    assert_eq!(sent, [expected]);
}

#[test]
fn an_led_past_255_sets_the_flag() {
    let dark = vec![[0; 3]; 300];
    let sent = first_frame::<Asus, _>(Board::new(), &header(1, 300), &dark, 1.0);
    let heads: Vec<[u8; 2]> = sent.iter().map(|report| [report[2], report[3]]).collect();
    assert_eq!(heads[12..], [[0x01, 240], [0x11, 4], [0x91, 24]]);
}

/// 1 mA an LED that is dark, 60 more at full white, and what a header can carry: for every length, because each
/// value is rounded.
#[test]
fn full_white_stays_within_the_boards_current() {
    for zones in 1..=500 {
        let white = vec![[255; 3]; usize::from(zones)];
        let sent = first_frame::<Asus, _>(Board::new(), &header(0, zones), &white, 1.0);
        let light: u32 = sent
            .iter()
            .flat_map(|report| &report[5..5 + 3 * usize::from(report[4])])
            .map(|value| u32::from(*value))
            .sum();
        let milliamps = f64::from(light) * 20.0 / 255.0 + f64::from(zones);
        assert!(milliamps <= 2500.0, "{zones} LEDs: {milliamps} mA");
    }
}
