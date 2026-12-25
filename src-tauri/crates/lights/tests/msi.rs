use lights::driver::*;
use lights::drivers::msi::Msi;
use lights::life::Want;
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

/// The same source: settings that are all `ff`, and what a header that takes colours has in them. The
/// other header keeps its effect until a light wants it too.
#[test]
fn each_headers_settings_are_the_published_ones() {
    let mut board = Board::new();
    board.settings[1..].fill(0xFF);
    let mut world = World::new(board);
    open::<Msi, _>(&mut world, &header(0, 150)).unwrap();
    let zone =
        |world: &World<Board>, at: usize| [0, 4, 8, 10].map(|byte| world.fake.settings[at + byte]);
    assert_eq!(zone(&world, 31), [0x25, 0x29, 0x80, 200]);
    assert_eq!(zone(&world, 42), [0xFF; 4]);
    open::<Msi, _>(&mut world, &header(1, 150)).unwrap();
    assert_eq!(zone(&world, 31), [0x25, 0x29, 0x80, 200]);
    assert_eq!(zone(&world, 42), [0x25, 0x29, 0x80, 240]);
    let now = &world.fake.settings;
    assert_eq!((now[74], now[82], now[184]), (0x25, 0xF1, 0));
    assert!(now[53..74].iter().all(|byte| *byte == 0xFF), "not ours");
}

#[test]
fn a_header_takes_what_it_can_and_no_more() {
    for (part, most) in [(0, 200), (1, 240)] {
        let mut world = World::new(Board::new());
        assert!(Msi::look(&mut world, &header(part, most)).is_ok());
        let look = Msi::look(&mut world, &header(part, most + 1));
        let count = Some(Trouble::NeedsUser(UserStep::SetZoneCount));
        assert_eq!(look.err(), count);
    }
}

/// The other generations of boards answer to the same number with 112, 162 or 761 bytes.
#[test]
fn a_board_with_other_settings_is_left_alone() {
    for len in [112, 162, 187, 761] {
        let mut board = Board::new();
        (board.extra, board.settings) = (0, vec![0x52; len]);
        let mut world = World::new(board);
        let look = Msi::look(&mut world, &header(0, 40));
        assert_eq!(look.err(), Some(Trouble::Unsupported), "{len} bytes");
        assert!(world.sent.is_empty());
    }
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

/// Whichever goes first, the board is as it was before both.
#[test]
fn two_headers_share_a_board_and_never_mix() {
    for first_goes_first in [false, true] {
        let mut world = World::new(Board::new());
        let memory = world.fake.memory();
        let red = |_| Some(vec![[1.0, 0.0, 0.0]; 40]);
        let blue = |_| Some(vec![[0.0, 0.0, 1.0]; 40]);
        let mut first = open::<Msi, _>(&mut world, &header(0, 40)).unwrap();
        world.stream(&mut first.lane, ms(100), red);
        assert_eq!(world.fake.shown(1), [[9; 3]; 40], "nobody lights it");
        let mut second = open::<Msi, _>(&mut world, &header(1, 40)).unwrap();
        assert_eq!(world.fake.shown(0), [[255, 0, 0]; 40], "no flash");
        world.stream(&mut second.lane, ms(100), blue);
        assert_eq!(world.fake.shown(0), [[255, 0, 0]; 40]);
        assert_eq!(world.fake.shown(1), [[0, 0, 255]; 40]);

        let mut leaving = [first, second];
        if !first_goes_first {
            leaving.reverse();
        }
        for light in leaving {
            close(&mut world, light, End::PutBack).unwrap();
        }
        assert_eq!(world.fake.memory(), memory);
        assert!(world.fake.closest >= ms(13), "{:?}", world.fake.closest);
    }
}

const EFFECT: [[u8; 3]; 40] = [[9; 3]; 40];

/// While the other stays lit, and without a picture of its own lost.
#[test]
fn a_header_that_leaves_has_its_effect_at_once() {
    for (leaves, stays) in [(0, 1), (1, 0)] {
        let mut world = World::new(Board::new());
        let memory = world.fake.memory();
        let red = |_| Some(vec![[1.0, 0.0, 0.0]; 40]);
        let mut lights = [0, 1].map(|part| {
            let mut light = open::<Msi, _>(&mut world, &header(part, 40)).unwrap();
            world.stream(&mut light.lane, ms(100), red);
            light
        });
        if leaves == 1 {
            lights.reverse();
        }
        let [first, mut second] = lights;
        close(&mut world, first, End::PutBack).unwrap();
        assert_eq!(world.fake.shown(leaves), EFFECT);
        assert_eq!(world.fake.shown(stays), [[255, 0, 0]; 40]);
        world.stream(&mut second.lane, secs(12), red);
        assert_eq!(world.fake.shown(leaves), EFFECT);
        assert_eq!(world.fake.shown(stays), [[255, 0, 0]; 40]);
        close(&mut world, second, End::PutBack).unwrap();
        assert_eq!(world.fake.memory(), memory);
    }
}

#[test]
fn a_header_without_an_effect_does_not_keep_our_last_picture() {
    let mut world = World::new(Board::new());
    world.fake.user_sets(2);
    let mut light = open::<Msi, _>(&mut world, &header(1, 40)).unwrap();
    world.stream(&mut light.lane, ms(100), |_| Some(vec![[1.0; 3]; 40]));
    close(&mut world, light, End::PutBack).unwrap();
    assert_eq!(world.fake.shown(1), [[0; 3]; 40]);
}

/// An Off keeps the board, so what the user had is known when the light starts again. The other header
/// comes and goes in between and wakes nothing.
#[test]
fn what_the_user_had_outlives_an_off() {
    let mut world = World::new(Board::new());
    let memory = world.fake.memory();
    let first = open::<Msi, _>(&mut world, &header(0, 40)).unwrap();
    close(&mut world, first, End::Dark).unwrap();
    let second = open::<Msi, _>(&mut world, &header(1, 40)).unwrap();
    close(&mut world, second, End::PutBack).unwrap();
    assert_eq!(world.fake.shown(0), [[0; 3]; 40], "it was switched off");
    assert_eq!(world.fake.shown(1), EFFECT);

    let first = open::<Msi, _>(&mut world, &header(0, 40)).unwrap();
    close(&mut world, first, End::PutBack).unwrap();
    assert_eq!(world.fake.memory(), memory);
}

/// A crash leaves the board in our colours until the computer restarts, and the settings say that they are
/// ours. The app starts again hours later, with the light switched off in it.
#[test]
fn a_board_a_crash_left_in_our_colours_is_put_back_hours_later() {
    let after = |change: fn(&mut Board)| {
        let mut host = Host::<Msi, _>::new(Board::new(), &header(1, 40));
        let memory = host.world.fake.memory();
        host.wants(Want::Lit);
        host.run(secs(3), Some(&[[1.0; 3]; 40]));
        host.crash(secs(7200));
        change(&mut host.world.fake);
        let found = host.world.fake.memory();
        host.run(secs(3), None);
        assert!(!host.life.owes());
        let now = host.world.fake.memory();
        (now == memory, now == found)
    };
    assert_eq!(after(|_| ()), (true, false));
    // Another program sends colours to the board's own lights by now.
    assert_eq!(after(|board| board.settings[75] = 77), (false, true));
}

/// By the product id, or by the serial number behind the id newer boards share.
#[test]
fn a_board_offers_the_headers_it_has() {
    let two = |board: &Option<UsbDevice>| {
        let setup = Setup {
            usb: board.clone(),
            ..header(1, 40)
        };
        let parts = Msi::parts(&mut World::new(Board::new()), &setup).map(|parts| parts.len());
        let look = Msi::look(&mut World::new(Board::new()), &setup);
        assert_eq!(look.is_ok(), parts == Ok(2), "{board:?}");
        parts
    };
    assert_eq!(two(&board(0x1462, 0x7D90, None)), Ok(2));
    assert_eq!(two(&board(0x1462, 0x7C67, None)), Ok(1));
    assert_eq!(two(&board(0x0DB0, 0x0076, Some("7D9022120204"))), Ok(2));
    assert_eq!(two(&board(0x0DB0, 0x0076, Some("7E0322120204"))), Ok(1));
    for serial in [
        None,
        Some(""),
        Some("7D"),
        Some("7DFF22120204"),
        Some("é7D90"),
    ] {
        let unknown = two(&board(0x0DB0, 0x0076, serial));
        assert_eq!(unknown, Err(Trouble::Unsupported), "{serial:?}");
    }
    assert_eq!(two(&None), Ok(1), "never a header it may not have");
    let Seek::Hid(boards) = Msi::CARD.seek else {
        panic!("it is found on USB");
    };
    assert_eq!(boards.len(), 69 + 14 + 1);
}

/// 1 mA an LED that is dark, 60 more at full white, and what a header can carry: for every length, because each
/// value is rounded.
#[test]
fn full_white_stays_within_the_boards_current() {
    for zones in 1..=200 {
        let white = vec![[255; 3]; usize::from(zones)];
        let sent = first_frame::<Msi, _>(Board::new(), &header(0, zones), &white, 1.0);
        let light: u32 = sent[0][5..].iter().map(|value| u32::from(*value)).sum();
        let milliamps = f64::from(light) * 20.0 / 255.0 + f64::from(zones);
        assert!(milliamps <= 2500.0, "{zones} LEDs: {milliamps} mA");
    }
}
