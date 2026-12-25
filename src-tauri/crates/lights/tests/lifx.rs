use std::cell::Cell;

use lights::driver::*;
use lights::drivers::lifx::Lifx;
use lights::lane::Picture;
use lights::shape::Shape;
use lights::sim::*;

type Hsbk = [u16; 4];

type Serial = [u8; 6];

const SERIAL: Serial = [0xD0, 0x73, 0xD5, 0, 0x13, 0x37];

/// It says yes to a frame with its number, and answers a question with what it shows.
struct Lamp {
    serial: Serial,
    product: u32,
    /// Major, minor.
    firmware: (u16, u16),
    /// Beside the answer bits of every message.
    flags: u8,
    on: bool,
    /// It calls itself lit until then.
    lit_until: Duration,
    cells: Vec<Hsbk>,
    /// Tiles, and the width and height of one. No tiles: no matrix.
    grid: (usize, usize, usize),
    /// Cells of each tile that have no LED.
    unlit: &'static [usize],
    /// The second buffer of a matrix, for one that has it.
    hidden: Vec<Hsbk>,
    /// Zones a strip was given and does not show yet.
    stored: Vec<(usize, Hsbk)>,
    /// The white LEDs are lit, which only the message for the whole light does.
    white: bool,
    /// The settings of its own effect; the fifth byte is what runs.
    effect: Vec<u8>,
    /// How many power orders from now on never arrive.
    lost: u8,
    /// It took a colour while it still called itself lit after an off, or was told to stop an effect
    /// while it was off.
    flashed: bool,
    /// Messages it says it does not know.
    cannot: fn(u16) -> bool,
    /// Messages it never gets.
    deaf_to: &'static [u16],
    /// Questions it answers with no brightness while it is off.
    hides_brightness: &'static [u16],
    heard: Vec<u16>,
    /// Payloads of a real light, given in the place of its own.
    recorded: Vec<(u16, &'static str)>,
    /// Somebody searched for it.
    sought: Cell<bool>,
}

impl Lamp {
    fn new() -> Self {
        Self {
            serial: SERIAL,
            product: 59,
            firmware: (3, 90),
            flags: 0,
            on: true,
            lit_until: Duration::ZERO,
            cells: vec![[100, 200, 30000, 2700]],
            grid: (0, 0, 0),
            unlit: &[],
            hidden: vec![],
            stored: vec![],
            white: true,
            effect: vec![],
            lost: 0,
            flashed: false,
            cannot: |_| false,
            deaf_to: &[],
            hides_brightness: &[],
            heard: vec![],
            recorded: vec![],
            sought: Cell::new(false),
        }
    }

    fn strip(zones: u16) -> Self {
        Self {
            product: 117,
            cells: (0..zones).map(|zone| [zone, 200, 30000, 2700]).collect(),
            white: false,
            effect: vec![0; 59],
            ..Self::new()
        }
    }

    fn matrix(product: u32, grid: (usize, usize, usize), unlit: &'static [usize]) -> Self {
        let (tiles, width, height) = grid;
        let cells = 0..tiles * width * height;
        let cells: Vec<Hsbk> = cells.map(|cell| [cell as u16, 200, 30000, 2700]).collect();
        Self {
            product,
            hidden: vec![[0; 4]; cells.len()],
            cells,
            grid,
            unlit,
            white: false,
            effect: vec![0; 186],
            ..Self::new()
        }
    }

    fn tiles(count: usize) -> Self {
        Self::matrix(55, (count, 8, 8), &[])
    }

    /// One record for each tile, with its sense of gravity and its place, and the count at the end.
    fn chain(&self, record: impl Fn(usize) -> ([i16; 3], [f32; 2])) -> Vec<u8> {
        let (tiles, width, height) = self.grid;
        let mut chain = vec![0];
        for (gravity, place) in (0..tiles).map(record) {
            let start = chain.len();
            chain.extend(gravity.iter().flat_map(|axis| axis.to_le_bytes()));
            chain.extend([0x33; 2]);
            chain.extend(place.iter().flat_map(|axis| axis.to_le_bytes()));
            chain.extend([width as u8, height as u8]);
            chain.push(if self.hidden.is_empty() { 1 } else { 50 });
            chain.resize(start + 55, 0);
        }
        chain.resize(1 + 16 * 55, 0);
        chain.push(tiles as u8);
        chain
    }

    /// The reserved bytes are not zero and the origin is 1, as in replies of real lights.
    fn reply(&self, kind: u16, source: &[u8], number: u8, payload: &[u8]) -> Vec<u8> {
        let mut out = vec![0; 36];
        let size = 36 + payload.len() as u16;
        out[..2].copy_from_slice(&size.to_le_bytes());
        out[2..4].copy_from_slice(&[0, 0x54]);
        out[4..8].copy_from_slice(source);
        out[8..14].copy_from_slice(&self.serial);
        out[16..22].copy_from_slice(b"LIFXV2");
        out[22] = self.flags;
        out[23] = number;
        out[24..32].fill(0x55);
        out[32..34].copy_from_slice(&kind.to_le_bytes());
        out.extend(payload);
        out
    }

    fn answers(&self, now: Duration, kind: u16, payload: &[u8]) -> Vec<(u16, Vec<u8>)> {
        let wire = |[hue, saturation, brightness, kelvin]: Hsbk| {
            let hides = !self.on && self.hides_brightness.contains(&kind);
            let brightness = if hides { 0 } else { brightness };
            wire([hue, saturation, brightness, kelvin])
        };
        let answer = match kind {
            14 => {
                let mut firmware = vec![0x77; 16];
                firmware.extend(self.firmware.1.to_le_bytes());
                firmware.extend(self.firmware.0.to_le_bytes());
                (15, firmware)
            }
            32 => {
                let mut version = vec![1, 0, 0, 0];
                version.extend(self.product.to_le_bytes());
                version.extend([0x33; 4]);
                (33, version)
            }
            101 => {
                let mut state = wire(self.cells[0]).to_vec();
                state.extend([0x33; 2]);
                let on = self.on || now < self.lit_until;
                state.extend((if on { u16::MAX } else { 0 }).to_le_bytes());
                state.extend(b"Desk");
                state.resize(52, 0);
                (107, state)
            }
            511 if !self.effect.is_empty() => {
                let parts = self.cells.chunks(82).enumerate();
                let part = |(part, cells): (usize, &[Hsbk])| {
                    let mut zones = (self.cells.len() as u16).to_le_bytes().to_vec();
                    zones.extend((part as u16 * 82).to_le_bytes());
                    zones.push(cells.len() as u8);
                    zones.extend(cells.iter().flat_map(|cell| wire(*cell)));
                    zones.resize(5 + 82 * 8, 0);
                    (512, zones)
                };
                return parts.map(part).collect();
            }
            507 if self.effect.len() == 59 => (509, self.effect.clone()),
            701 if self.grid.0 > 0 => (702, self.chain(|_| ([-1; 3], [0.0; 2]))),
            707 if self.grid.0 > 0 => {
                let [first, count, 0, x, y, width] = payload[..] else {
                    panic!("{payload:?}");
                };
                let (_, wide, high) = self.grid;
                assert_eq!((x, usize::from(width)), (0, wide));
                let tile = |tile: u8| {
                    let mut part = vec![tile, 0x33, x, y, width];
                    let from = usize::from(tile) * wide * high + usize::from(y) * wide;
                    let end = (usize::from(tile) + 1) * wide * high;
                    let cells = self.cells[from..end].iter().take(64 / wide * wide);
                    part.extend(cells.flat_map(|cell| wire(*cell)));
                    part.resize(5 + 512, 0);
                    (711, part)
                };
                return (first..first + count).map(tile).collect();
            }
            718 if self.effect.len() == 186 => {
                assert_eq!(payload, [0; 2]);
                (720, [&[0], &self.effect[..]].concat())
            }
            _ => return vec![],
        };
        vec![answer]
    }

    fn effect(&mut self, settings: &[u8]) {
        assert_eq!(settings.len(), self.effect.len());
        self.flashed |= !self.on;
        self.effect = settings.to_vec();
    }

    fn runs(&self) -> bool {
        self.effect.get(4).is_some_and(|kind| *kind > 0)
    }
}

fn wire(hsbk: Hsbk) -> [u8; 8] {
    let [h, s, b, k] = hsbk.map(u16::to_le_bytes);
    [h[0], h[1], s[0], s[1], b[0], b[1], k[0], k[1]]
}

fn word(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn hsbk(bytes: &[u8]) -> Hsbk {
    [0, 2, 4, 6].map(|at| word(bytes, at))
}

/// What a colour looks like.
fn seen([hue, saturation, brightness, _]: Hsbk) -> [u8; 3] {
    let level = (brightness >> 8) as u8;
    match hue {
        _ if saturation == 0 => [level; 3],
        0 => [level, 0, 0],
        21845 => [0, level, 0],
        _ => [0, 0, level],
    }
}

impl Fake for Lamp {
    fn sight(&self) -> Vec<u8> {
        self.sought.set(true);
        self.reply(3, &[2, 0, 0, 0], 0, &[1, 0x7C, 0xDD, 0, 0])
    }
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        assert_eq!(usize::from(word(bytes, 0)), bytes.len());
        let tagged = bytes[8..16] == [0; 8];
        assert_eq!(bytes[2..4], [0, if tagged { 0x34 } else { 0x14 }]);
        if !tagged && bytes[8..14] != self.serial {
            return vec![];
        }
        let (source, flags, number) = (&bytes[4..8], bytes[22], bytes[23]);
        let (kind, payload) = (word(bytes, 32), &bytes[36..]);
        if self.deaf_to.contains(&kind) {
            return vec![];
        }
        self.heard.push(kind);
        if (self.cannot)(kind) {
            return vec![self.reply(223, source, number, &kind.to_le_bytes())];
        }
        match kind {
            102 => {
                assert_eq!(payload.len(), 13);
                self.flashed |= !self.on && now < self.lit_until;
                self.cells.fill(hsbk(&payload[1..]));
                self.white = true;
            }
            510 => {
                assert_eq!(payload.len(), 664);
                let (from, count) = (usize::from(word(payload, 5)), usize::from(payload[7]));
                let zones = payload[8..].chunks(8).take(count).map(hsbk);
                self.stored
                    .extend(zones.enumerate().map(|(at, zone)| (from + at, zone)));
                if payload[4] == 1 {
                    for (at, zone) in std::mem::take(&mut self.stored) {
                        self.cells[at] = zone;
                    }
                    self.white = false;
                }
            }
            508 => self.effect(payload),
            719 => self.effect(&payload[2..]),
            715 => {
                assert_eq!(payload.len(), 522);
                let [tile, 1, buffer, 0, y, width] = payload[..6] else {
                    panic!("{:?}", &payload[..6]);
                };
                let (_, wide, high) = self.grid;
                assert_eq!(usize::from(width), wide);
                let from = usize::from(tile) * wide * high + usize::from(y) * wide;
                let end = (usize::from(tile) + 1) * wide * high;
                let cells = payload[10..].chunks(8).map(hsbk).take(64 / wide * wide);
                let buffers = [&mut self.cells, &mut self.hidden];
                let buffer = buffers.into_iter().nth(usize::from(buffer));
                // One that it does not have is written to nowhere.
                if let Some(tile) = buffer.and_then(|buffer| buffer.get_mut(from..end)) {
                    for (cell, colour) in tile.iter_mut().zip(cells) {
                        *cell = colour;
                    }
                }
                self.white = false;
            }
            716 => {
                assert_eq!(payload.len(), 15);
                let (_, wide, high) = self.grid;
                assert_eq!(
                    payload[1..10],
                    [1, 1, 0, 0, 0, 0, 0, wide as u8, high as u8]
                );
                let from = usize::from(payload[0]) * wide * high;
                let tile = from..from + wide * high;
                if let Some(hidden) = self.hidden.get(tile.clone()) {
                    self.cells[tile].copy_from_slice(hidden);
                }
            }
            117 if self.lost > 0 => {
                self.lost -= 1;
                return vec![];
            }
            117 => {
                let on = word(payload, 0) > 0;
                if self.on && !on {
                    self.lit_until = now + ms(120);
                }
                self.on = on;
            }
            question => {
                let mut answers = self.answers(now, question, payload);
                for (kind, answer) in &mut answers {
                    if let Some((_, payload)) = self.recorded.iter().find(|(of, _)| of == kind) {
                        let payload = bytes_of(payload);
                        answer[..payload.len()].copy_from_slice(&payload);
                    }
                }
                let reply =
                    |(kind, answer): &(u16, Vec<u8>)| self.reply(*kind, source, number, answer);
                return answers.iter().map(reply).collect();
            }
        }
        if flags & 2 > 0 {
            vec![self.reply(45, source, number, &[])]
        } else {
            vec![]
        }
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        let lit = |hsbk: &Hsbk| match hsbk {
            _ if !self.on => [0; 3],
            _ if self.runs() => [9, 9, 9],
            hsbk => seen(*hsbk),
        };
        let a_tile = match self.grid {
            (0, ..) => self.cells.len(),
            (_, wide, high) => wide * high,
        };
        let cells = self.cells.iter().enumerate();
        let lamps = cells.filter(|(at, _)| !self.unlit.contains(&(at % a_tile)));
        lamps.map(|(_, cell)| lit(cell)).collect()
    }
    fn memory(&self) -> String {
        // The first four bytes of an effect are the number of whoever started it.
        // One that is off gets no order about an effect, so there it is lost: see
        // `an_effect_is_not_started_again_after_an_off`.
        let effect = self.effect.get(4..).filter(|_| self.on);
        format!("{} {} {effect:?} {:?}", self.on, self.white, self.cells)
    }
    fn user_sets(&mut self, which: u8) {
        self.on = which != 2;
        match which {
            0 => {
                self.cells.fill([0, 0, 40000, 3500]);
                self.white = true;
            }
            1 if !self.effect.is_empty() => {
                self.effect.fill(7);
                self.effect[4] = 1;
            }
            _ => {}
        }
    }
    fn tells_a_person(&self, which: u8) -> bool {
        which == 2 || which == 1 && !self.effect.is_empty()
    }
    /// Our colours, under somebody's effect.
    fn keeps_ours(&self, _: u8, which: u8) -> bool {
        which == 1
    }
    fn restart(&mut self) {
        self.stored.clear();
        self.hidden.fill([0; 4]);
    }
}

fn opened(lamp: Lamp) -> (World<Lamp>, Opened<Lifx>) {
    let mut world = World::new(lamp);
    let opened = open::<Lifx, _>(&mut world, &Setup::default()).unwrap();
    world.sent.clear();
    (world, opened)
}

fn bytes_of(hex: &str) -> Vec<u8> {
    let digits = |at: usize| u8::from_str_radix(&hex[at..at + 2], 16).unwrap();
    (0..hex.len()).step_by(2).map(digits).collect()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// What the light is refused with.
fn refused(lamp: Lamp) -> Trouble {
    let look = Lifx::look(&mut World::new(lamp), &Setup::default());
    look.err().unwrap()
}

fn moving(zones: usize) -> impl FnMut(Duration) -> Option<Vec<[f32; 3]>> {
    move |now| {
        Some(vec![
            [(now.as_millis() % 200) as f32 / 200.0, 0.5, 0.0];
            zones
        ])
    }
}

#[test]
fn a_bulb_conforms() {
    conform::<Lifx, _>(Lamp::new, &Setup::default());
}

#[test]
fn a_frame_is_the_documented_layout() {
    let sent = first_frame::<Lifx, _>(Lamp::new(), &Setup::default(), &[[0, 255, 0]], 1.0);
    // The vendor's own example, with 6500 K and a fade of 33 ms in the place of 3500 K and none.
    let documented = "3100001402000000 d073d50013370000 000000000000 0201 0000000000000000 \
                      66000000 00 5555ffffffff6419 21000000";
    assert_eq!(hex(&sent[0]), documented.replace(char::is_whitespace, ""));
}

/// What a Mini said about itself, recorded by `anirudhlath/dj-ledfx`.
#[test]
fn it_reads_what_a_real_bulb_said() {
    let mut lamp = Lamp::new();
    lamp.recorded = vec![
        (15, "004ce277b4bf1e17004ce277b4bf1e175a000300"),
        (33, "010000003b00000001020320"),
    ];
    let look = Lifx::look(&mut World::new(lamp), &Setup::default()).unwrap();
    let met = Met {
        identity: Some("d073d5001337".into()),
        model: Some("59".into()),
        name: Some("Desk".into()),
    };
    assert_eq!(look.met, Some(met));
}

/// A light can answer a search 14 s late, and the same question sent to it alone at once.
#[test]
fn opening_it_needs_no_search() {
    let (world, _) = opened(Lamp::new());
    assert!(!world.fake.sought.get());
}

#[test]
fn firmware_1_is_asked_one_thing_and_left_alone() {
    let mut world = World::new(Lamp {
        firmware: (1, 22),
        ..Lamp::new()
    });
    let look = Lifx::look(&mut world, &Setup::default());
    assert_eq!(look.err(), Some(Trouble::Unsupported));
    assert_eq!(world.fake.heard, [14]);
}

/// It has no light, and says so to every message about one.
#[test]
fn a_wall_switch_is_refused() {
    // The second is newer than the table, so it has to say it.
    for (product, asked) in [(70, vec![14, 32]), (9999, vec![14, 32, 101])] {
        let mut world = World::new(Lamp {
            product,
            cannot: |kind| kind >= 100,
            ..Lamp::new()
        });
        let look = Lifx::look(&mut world, &Setup::default());
        assert_eq!(look.err(), Some(Trouble::Unsupported), "{product}");
        assert_eq!(world.fake.heard, asked);
    }
}

#[test]
fn a_light_on_thread_is_refused() {
    let on_thread = Lamp {
        flags: 8,
        ..Lamp::new()
    };
    let to_wifi = Trouble::NeedsUser(UserStep::MoveToWifi);
    assert_eq!(refused(on_thread), to_wifi);
}

#[test]
fn a_jump_is_not_faded() {
    let (world, mut opened) = opened(Lamp::new());
    opened.lane.post(
        &Picture {
            cut: true,
            ..Picture::drawn(&[[1.0; 3]])
        },
        world.now,
    );
    let packet = opened.lane.step(world.now).0.packets()[0].clone();
    assert_eq!(packet[45..], [0; 4]);
}

/// The light fades hue and saturation by themselves: red that goes black by way of hue 0 and no
/// saturation goes through white, and blue also through every hue between.
#[test]
fn black_and_grey_keep_the_hue() {
    let (mut world, mut opened) = opened(Lamp::new());
    let mut show = |rgb: [f32; 3]| {
        world.stream(&mut opened.lane, ms(100), |_| Some(vec![rgb]));
        world.fake.cells[0]
    };
    assert_eq!(show([0.0, 0.0, 1.0]), [43691, 65535, 65535, 6500]);
    assert_eq!(show([0.0; 3]), [43691, 65535, 0, 6500]);
    assert_eq!(show([1.0; 3]), [43691, 0, 65535, 6500]);
    assert_eq!(show([0.0; 3]), [43691, 0, 0, 6500]);
}

#[test]
fn a_white_lamp_gets_brightness_in_its_own_white() {
    let (mut world, mut opened) = opened(Lamp {
        product: 51,
        ..Lamp::new()
    });
    let mut show = |rgb: [f32; 3]| {
        world.stream(&mut opened.lane, ms(100), |_| Some(vec![rgb]));
        world.fake.cells[0]
    };
    // 0.2126, 0.7152 and 0.0722 of 65535.
    assert_eq!(show([1.0, 0.0, 0.0]), [0, 0, 13933, 2700]);
    assert_eq!(show([0.0, 1.0, 0.0]), [0, 0, 46871, 2700]);
    assert_eq!(show([0.0, 0.0, 1.0]), [0, 0, 4732, 2700]);
    assert_eq!(show([1.0; 3]), [0, 0, 65535, 2700]);
    close(&mut world, opened, End::PutBack).unwrap();
    assert_eq!(world.fake.memory(), Lamp::new().memory());
}

#[test]
fn the_numbers_go_round_without_a_gap() {
    let (mut world, mut opened) = opened(Lamp::new());
    world.stream(&mut opened.lane, secs(30), moving(1));
    let widest = world.sent.windows(2).map(|pair| pair[1].0 - pair[0].0);
    assert!(widest.max() <= Some(ms(41)));
}

#[test]
fn a_dead_bulb_gets_one_frame_a_second() {
    let (mut world, mut opened) = opened(Lamp::new());
    world.stream(&mut opened.lane, secs(1), moving(1));
    world.dead = true;
    world.stream(&mut opened.lane, secs(13), moving(1));
    world.sent.clear();
    world.stream(&mut opened.lane, secs(10), moving(1));
    assert!(opened.lane.is_silent());
    let frames = world.sent.iter().filter(|(_, len)| *len == 49).count();
    assert!((9..=11).contains(&frames), "{frames}");
}

/// The router gave its address to the neighbour's lamp.
#[test]
fn another_light_at_the_same_address_is_not_painted() {
    let (mut world, mut opened) = opened(Lamp::new());
    world.stream(&mut opened.lane, secs(1), moving(1));
    world.fake = Lamp {
        serial: [0xD0, 0x73, 0xD5, 9, 9, 9],
        ..Lamp::new()
    };
    let memory = world.fake.memory();
    let news = world.stream(&mut opened.lane, secs(13), moving(1));
    assert_eq!(world.fake.memory(), memory);
    assert!(opened.lane.is_silent(), "{news:?}");
    let left = close(&mut world, opened, End::Dark);
    assert_eq!(left, Err(Trouble::Silent));
    assert_eq!(world.fake.memory(), memory);
}

#[test]
fn an_off_somebody_else_says_is_no_news() {
    let (mut world, mut opened) = opened(Lamp::new());
    world.stream(&mut opened.lane, secs(2), moving(1));
    let stranger = Lamp {
        serial: [1, 2, 3, 4, 5, 6],
        on: false,
        ..Lamp::new()
    };
    let (kind, state) = &stranger.answers(world.now, 101, &[])[0];
    world.arrives(stranger.reply(*kind, &[2, 0, 0, 0], 0, state));
    let news = world.stream(&mut opened.lane, ms(5), |_| None);
    assert!(news.contains(&News::Noise), "{news:?}");
}

#[test]
fn an_answer_to_something_older_is_no_yes() {
    // The yes to the colour comes twice, the second time after the power order that was lost.
    let mut world = World::new(Lamp::new());
    world.fake.user_sets(2);
    (world.double, world.fake.lost) = (true, 1);
    open::<Lifx, _>(&mut world, &Setup::default()).unwrap();
    assert!(world.fake.on, "a late yes was believed");
}

/// Two frames are unanswered when the Off comes, and its order is lost. Over all these lengths a
/// frame's number is sometimes the script's own.
#[test]
fn the_yes_to_a_frame_is_no_yes_to_the_off() {
    for frames in 1..12 {
        let (mut world, mut opened) = opened(Lamp::new());
        world.delay = ms(200);
        world.stream(&mut opened.lane, ms(33) * frames, moving(1));
        world.fake.lost = 1;
        Lifx::leave(&mut world, opened.before.as_ref(), None, End::Dark).unwrap();
        assert!(!world.fake.on, "after {frames} frames");
    }
}

#[test]
fn it_comes_on_in_the_users_colour_after_an_off() {
    let (mut world, mut opened) = opened(Lamp::new());
    world.stream(&mut opened.lane, ms(500), moving(1));
    close(&mut world, opened, End::Dark).unwrap();
    assert_eq!(world.fake.cells, Lamp::new().cells);
    assert!(!world.fake.flashed, "the colour came before it was dark");
}

#[test]
fn strips_conform() {
    for zones in [16, 82, 100] {
        conform::<Lifx, _>(|| Lamp::strip(zones), &Setup::default());
    }
}

/// Bytes from the vendor's table of fields; an encoder that reads its `protocol.yml` gives the same.
#[test]
fn a_strips_frame_is_the_documented_layout() {
    let colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
    let sent = first_frame::<Lifx, _>(Lamp::strip(3), &Setup::default(), &colours, 1.0);
    let documented = "bc02001402000000 d073d50013370000 000000000000 0201 0000000000000000 \
                      fe010000 32000000 01 0000 03 \
                      0000ffffffff6419 5555ffffffff6419 abaaffffffff6419";
    let documented = documented.replace(char::is_whitespace, "");
    assert_eq!(hex(&sent[0]), format!("{documented:0<1400}"));
}

#[test]
fn a_long_strip_shows_both_parts_at_once() {
    let picture = vec![[255, 0, 0]; 100];
    let sent = first_frame::<Lifx, _>(Lamp::strip(100), &Setup::default(), &picture, 1.0);
    assert_eq!(sent.len(), 2);
    let mut lamp = Lamp::strip(100);
    let before = lamp.cells.clone();
    assert!(lamp.hear(ms(0), &sent[0]).is_empty(), "a yes to half");
    assert_eq!(lamp.cells, before);
    assert_eq!(lamp.hear(ms(0), &sent[1]).len(), 1);
    assert_eq!(lamp.shows(), picture);
}

#[test]
fn a_plain_white_strip_gets_its_white_leds_back() {
    let mut lamp = Lamp::strip(16);
    lamp.user_sets(0);
    let (mut world, mut opened) = opened(lamp);
    world.stream(&mut opened.lane, ms(500), moving(16));
    assert!(!world.fake.white);
    world.fake.heard.clear();
    close(&mut world, opened, End::PutBack).unwrap();
    assert!(world.fake.white);
    assert!(!world.fake.heard.contains(&510));
}

/// A Tile that is off flashes when it is told to stop an effect.
#[test]
fn an_effect_is_stopped_only_when_one_runs_and_started_again() {
    for (user, orders) in [(0, 0), (1, 2), (2, 0)] {
        let mut lamp = Lamp::strip(16);
        lamp.user_sets(user);
        let (mut world, mut opened) = opened(lamp);
        world.stream(&mut opened.lane, ms(500), moving(16));
        assert!(!world.fake.runs());
        close(&mut world, opened, End::PutBack).unwrap();
        let sent = world.fake.heard.iter().filter(|kind| **kind == 508);
        assert_eq!(sent.count(), orders, "user state {user}");
        assert_eq!(world.fake.runs(), user == 1);
        assert!(!world.fake.flashed, "user state {user}");
    }
}

/// It takes a moment to stop. Until it has said once that nothing runs, what it names is the effect
/// from before us, not somebody's new choice.
#[test]
fn an_effect_it_has_not_stopped_yet_is_no_person() {
    let mut lamp = Lamp::strip(16);
    lamp.user_sets(1);
    let running = lamp.effect.clone();
    let (mut world, mut opened) = opened(lamp);
    world.fake.effect = running.clone();
    let news = world.stream(&mut opened.lane, secs(12), moving(16));
    assert!(!news.contains(&News::TakenOver), "{news:?}");
    world.fake.effect = vec![0; 59];
    world.stream(&mut opened.lane, secs(6), moving(16));
    world.fake.effect = running;
    let news = world.stream(&mut opened.lane, secs(12), moving(16));
    assert!(news.contains(&News::TakenOver), "{news:?}");
}

/// An Off ends the user's effect for good: some lights flash when they get an order about one while they
/// are off. The strip comes on in the picture the effect had when we came.
#[test]
fn an_effect_is_not_started_again_after_an_off() {
    let mut lamp = Lamp::strip(16);
    lamp.user_sets(1);
    let cells = lamp.cells.clone();
    let (mut world, mut opened) = opened(lamp);
    world.stream(&mut opened.lane, ms(500), moving(16));
    close(&mut world, opened, End::Dark).unwrap();
    assert!(!world.fake.on && !world.fake.runs() && !world.fake.flashed);
    assert_eq!(world.fake.cells, cells);
}

#[test]
fn a_strip_that_knows_no_effects_is_opened() {
    let lamp = || Lamp {
        cannot: |kind| kind == 507 || kind == 508,
        ..Lamp::strip(16)
    };
    let (mut world, mut opened) = opened(lamp());
    world.stream(&mut opened.lane, secs(6), moving(16));
    close(&mut world, opened, End::PutBack).unwrap();
    assert_eq!(world.fake.memory(), lamp().memory());
}

/// Home Assistant's code says that a strip does not tell how bright its zones are while it is off.
#[test]
fn a_light_that_hides_its_brightness_while_off_does_not_come_on_black() {
    type Hides = (fn() -> Lamp, &'static [u16], bool);
    let kinds: [Hides; 4] = [
        (|| Lamp::strip(16), &[511], true),
        (candle, &[707], true),
        // Not even the answer about the whole light has it: the colours are kept, and can be seen.
        (|| Lamp::strip(16), &[511, 101], false),
        (candle, &[707, 101], false),
    ];
    for (lamp, hides_brightness, is_told) in kinds {
        for end in [End::PutBack, End::Dark] {
            let mut lamp = lamp();
            lamp.hides_brightness = hides_brightness;
            lamp.user_sets(2);
            let before = lamp.cells.clone();
            let (mut world, mut opened) = opened(lamp);
            let zones = opened.shape.zones();
            world.stream(&mut opened.lane, ms(500), moving(zones));
            close(&mut world, opened, end).unwrap();
            assert!(!world.fake.on);
            for (cell, user) in world.fake.cells.iter().zip(before) {
                assert_eq!([cell[0], cell[1], cell[3]], [user[0], user[1], user[3]]);
                assert!(cell[2] == user[2] || !is_told && cell[2] > 0, "{cell:?}");
            }
        }
    }
}

/// One zone that is lit is proof that it does tell, and dark zones are then the user's own.
#[test]
fn dark_zones_of_a_strip_that_is_off_stay_dark() {
    let mut lamp = Lamp::strip(16);
    lamp.cells[3..].fill([0, 0, 0, 3500]);
    lamp.user_sets(2);
    let memory = lamp.memory();
    let (mut world, mut opened) = opened(lamp);
    world.stream(&mut opened.lane, ms(500), moving(16));
    close(&mut world, opened, End::PutBack).unwrap();
    assert_eq!(world.fake.memory(), memory);
}

#[test]
fn a_strip_that_takes_no_picture_says_why() {
    let old = |product, firmware| Lamp {
        product,
        firmware,
        ..Lamp::strip(16)
    };
    let update = Trouble::NeedsUser(UserStep::UpdateFirmware);
    assert_eq!(refused(old(32, (2, 76))), update);
    assert_eq!(refused(old(31, (2, 80))), Trouble::Unsupported);
    opened(old(32, (2, 77)));
}

#[test]
fn a_strip_newer_than_the_table_is_found_out() {
    let (world, opened) = opened(Lamp {
        product: 9999,
        ..Lamp::strip(20)
    });
    assert_eq!(opened.shape.zones(), 20);
    assert_eq!(world.fake.cells.len(), 20);
}

#[test]
fn a_strip_of_no_or_countless_zones_is_not_opened() {
    for count in [0, 65535] {
        let lamp = Lamp {
            recorded: vec![(512, if count == 0 { "0000" } else { "ffff" })],
            ..Lamp::strip(16)
        };
        assert_eq!(refused(lamp), Trouble::Silent);
    }
}

const CEILING: &[usize] = &[0, 1, 14, 15, 112, 113, 126];

fn candle() -> Lamp {
    Lamp::matrix(185, (1, 5, 6), &[1, 2, 3, 4])
}

fn long_ceiling() -> Lamp {
    Lamp::matrix(201, (1, 16, 8), CEILING)
}

#[test]
fn matrices_conform() {
    conform::<Lifx, _>(candle, &Setup::default());
    conform::<Lifx, _>(long_ceiling, &Setup::default());
    conform::<Lifx, _>(|| Lamp::tiles(5), &Setup::default());
    conform::<Lifx, _>(
        || Lamp::matrix(217, (1, 5, 11), &[2, 3, 4]),
        &Setup::default(),
    );
}

#[test]
fn a_large_one_without_a_second_buffer_conforms() {
    let lamp = || Lamp {
        hidden: vec![],
        ..long_ceiling()
    };
    conform::<Lifx, _>(lamp, &Setup::default());
    let sent = first_frame::<Lifx, _>(lamp(), &Setup::default(), &[[255; 3]; 121], 1.0);
    // Straight to the picture, without a fade: the second message would stop that of the first.
    let heads: Vec<String> = sent.iter().map(|packet| hex(&packet[36..46])).collect();
    assert_eq!(heads, ["00010000001000000000", "00010000041000000000"]);
}

/// Bytes from the vendor's table of fields; an encoder that reads its `protocol.yml` gives the same.
#[test]
fn a_tiles_frame_is_the_documented_layout() {
    let mut colours = [[0; 3]; 64];
    (colours[0], colours[1]) = ([255, 0, 0], [0, 255, 0]);
    let sent = first_frame::<Lifx, _>(Lamp::tiles(1), &Setup::default(), &colours, 1.0);
    let documented = "2e02001402000000 d073d50013370000 000000000000 0201 0000000000000000 \
                      cb020000 00 01 00 00 00 08 32000000 0000ffffffff6419 5555ffffffff6419";
    let documented = documented.replace(char::is_whitespace, "");
    let black = "0000000000006419".repeat(62);
    assert_eq!(hex(&sent[0]), format!("{documented}{black}"));
}

#[test]
fn a_large_picture_is_written_out_of_sight_and_shown_at_once() {
    let picture = vec![[255, 0, 0]; 121];
    let sent = first_frame::<Lifx, _>(long_ceiling(), &Setup::default(), &picture, 1.0);
    let heads: Vec<String> = sent.iter().map(|packet| hex(&packet[36..46])).collect();
    assert_eq!(heads[..2], ["00010100001000000000", "00010100041000000000"]);
    // The documented fields, with a fade of 100 ms.
    let shows = "3300001402000000 d073d50013370000 000000000000 0201 0000000000000000 \
                 cc020000 00 01 01 00 0000 0000 10 08 64000000 00";
    assert_eq!(hex(&sent[2]), shows.replace(char::is_whitespace, ""));

    let mut lamp = long_ceiling();
    let before = lamp.cells.clone();
    for packet in &sent[..2] {
        assert!(lamp.hear(ms(0), packet).is_empty(), "a yes to a part");
    }
    assert_eq!(lamp.cells, before);
    assert_eq!(lamp.hear(ms(0), &sent[2]).len(), 1);
    assert_eq!(lamp.shows(), picture);
}

/// Nobody has seen how a chain fades, or whether its tiles can be shown at once.
#[test]
fn a_chain_is_not_faded_and_only_its_last_tile_says_yes() {
    let picture = vec![[255, 0, 0]; 3 * 64];
    let sent = first_frame::<Lifx, _>(Lamp::tiles(3), &Setup::default(), &picture, 1.0);
    let heads: Vec<String> = sent.iter().map(|packet| hex(&packet[36..46])).collect();
    assert_eq!(
        heads,
        [
            "00010000000800000000",
            "01010000000800000000",
            "02010000000800000000"
        ]
    );
    let asks: Vec<u8> = sent.iter().map(|packet| packet[22]).collect();
    assert_eq!(asks, [0, 0, 2]);
}

/// The documentation says that the first cell lights it. On a real one three of the row were found to be
/// without an LED, and the second was not among them.
#[test]
fn the_tip_of_a_candle_is_one_zone() {
    let mut picture = vec![[0, 0, 255]; 26];
    picture[0] = [255, 0, 0];
    let mut lamp = candle();
    let sent = first_frame::<Lifx, _>(candle(), &Setup::default(), &picture, 1.0);
    lamp.hear(ms(0), &sent[0]);
    let row: Vec<[u8; 3]> = lamp.cells[..6].iter().map(|cell| seen(*cell)).collect();
    let (red, black, blue) = ([255, 0, 0], [0; 3], [0, 0, 255]);
    assert_eq!(row, [red, red, black, black, black, blue]);
}

fn faces(lamp: Lamp) -> Vec<(f32, f32)> {
    let look = Lifx::look(&mut World::new(lamp), &Setup::default());
    let Shape::Surface { cells } = look.unwrap().checked().unwrap().shape else {
        panic!("no surface");
    };
    // In cells of a Tile, 25 mm each.
    let round = |place: f32| (place * 40.0 * 100.0).round() / 100.0;
    cells
        .iter()
        .map(|cell| (round(cell.x), round(cell.y)))
        .collect()
}

/// What a real Candle, a real Tube and one tile of a real chain said about their grids. The first two
/// were recorded by `anirudhlath/dj-ledfx`; the last was posted in the vendor's forum.
#[test]
fn it_reads_what_real_grids_said() {
    let read = |lamp: Lamp, chain: &'static str| {
        faces(Lamp {
            recorded: vec![(702, chain)],
            ..lamp
        })
    };
    let of_the_candle = "00ffffffffffff0000000000000000000005063201000000b90000000800090600a2779d\
                         3e64561801a2779d3e6456187000040001000000";
    assert_eq!(read(candle(), of_the_candle).len(), 26);
    let of_the_tube = "00ffffffffffff00000000000000000000050b3201000000d90000000000090100a2779d3e\
                       64561801a2779d3e6456187000040001000000";
    let tube = Lamp::matrix(217, (1, 5, 11), &[2, 3, 4]);
    assert_eq!(read(tube, of_the_tube).len(), 52);
    let of_the_tile = "0089001effd0100000000000000000a03f08083201000000370000000a00000000623346aa\
                       30481500623346aa3048152d00030001000000";
    let tile = read(Lamp::tiles(1), of_the_tile);
    // It lies on its face, so it is not turned.
    assert_eq!((tile[0], tile[63]), ((-3.5, 3.5), (3.5, -3.5)));
}

fn chain_of(lamp: Lamp, record: impl Fn(usize) -> ([i16; 3], [f32; 2])) -> Lamp {
    let chain: &'static str = hex(&lamp.chain(record)).leak();
    Lamp {
        recorded: vec![(702, chain)],
        ..lamp
    }
}

/// Which cells are the corners of the picture, by the vendor's description of each turn: top left, top
/// right, bottom left, bottom right.
#[test]
fn a_turned_tile_is_where_the_vendor_says() {
    let (upright, upside_down) = ([0, 7, 56, 63], [63, 56, 7, 0]);
    let (left, right) = ([7, 63, 0, 56], [56, 0, 63, 7]);
    let turned = [
        ([-1, -1, -1], upright),
        ([0, -4000, 200], upright),
        ([100, 4000, 200], upside_down),
        ([4000, 100, 200], right),
        ([-4000, 100, 200], left),
        ([i16::MIN, 0, 0], left),
        // On its face and on its back.
        ([0, 100, 4000], upright),
        ([0, 100, -4000], upright),
    ];
    for (gravity, corners) in turned {
        let cells = faces(chain_of(Lamp::tiles(1), |_| (gravity, [0.0; 2])));
        assert_eq!(
            corners.map(|cell: usize| cells[cell]),
            [(-3.5, 3.5), (3.5, 3.5), (-3.5, -3.5), (3.5, -3.5)],
            "{gravity:?}"
        );
    }
}

/// A Luna has its sense of gravity on other axes, and is wider than high.
#[test]
fn a_luna_on_its_side_is_higher_than_wide() {
    let luna = || Lamp::matrix(219, (1, 7, 5), &[0, 6, 28, 34]);
    let width = |cells: &[(f32, f32)]| {
        let across = cells.iter().map(|cell| cell.0);
        across.clone().fold(f32::MIN, f32::max) - across.fold(f32::MAX, f32::min)
    };
    // 20 mm a cell.
    let upright = faces(chain_of(luna(), |_| ([-4000, 0, 0], [0.0; 2])));
    assert_eq!(width(&upright), 4.8);
    let left = faces(chain_of(luna(), |_| ([0, 0, 4000], [0.0; 2])));
    assert_eq!(width(&left), 3.2);
    // The second lit cell is the middle of its first row's left half: now low on the left.
    assert_eq!(upright[1], (-0.8, 1.6));
    assert_eq!(left[1], (-1.6, -0.8));
}

#[test]
fn tiles_stand_as_arranged_and_beside_each_other_when_nobody_did() {
    // The example of the documentation.
    let arranged = [[0.0, 0.0], [-0.5, 1.0], [0.5, -1.0]];
    let firsts = |places: [[f32; 2]; 3]| {
        let cells = faces(chain_of(Lamp::tiles(3), |tile| ([-1; 3], places[tile])));
        [cells[0], cells[64], cells[128]]
    };
    assert_eq!(firsts(arranged), [(-3.5, 3.5), (-7.5, 11.5), (0.5, -4.5)]);
    let row = [(-3.5, 3.5), (4.5, 3.5), (12.5, 3.5)];
    for nobody in [
        [[0.0; 2]; 3],
        [[0.0, 0.0], [2.0, 0.0], [0.5, 0.5]],
        [[0.0, 0.0], [f32::NAN, 0.0], [2.0, 0.0]],
        [[0.0, 0.0], [1.0, 0.0], [f32::INFINITY, 0.0]],
    ] {
        assert_eq!(firsts(nobody), row, "{nobody:?}");
    }
}

#[test]
fn an_impossible_grid_is_not_opened() {
    let grids = [
        (0, 8, 8),
        (17, 8, 8),
        (1, 0, 8),
        (1, 8, 0),
        (1, 65, 1),
        (1, 32, 32),
    ];
    for grid in grids {
        let told = Lamp {
            grid,
            ..Lamp::tiles(1)
        };
        let mut chain = told.chain(|_| ([0; 3], [0.0; 2]));
        chain.truncate(1 + 16 * 55);
        chain.push(grid.0 as u8);
        let lamp = Lamp {
            recorded: vec![(702, hex(&chain).leak())],
            ..Lamp::tiles(1)
        };
        assert_eq!(refused(lamp), Trouble::Garbled("tiles"), "{grid:?}");
    }
}

#[test]
fn a_grid_newer_than_the_table_is_found_out() {
    let (_, opened) = opened(Lamp::matrix(9999, (1, 6, 4), &[]));
    assert_eq!(opened.shape.zones(), 24);
}

/// Some firmware says no to what it does not know, and the rest says nothing.
#[test]
fn a_bulb_newer_than_the_table_is_opened_with_a_no_and_without() {
    let says_no: fn(u16) -> bool = |kind| kind >= 500;
    for cannot in [says_no, |_| false] {
        let (_, opened) = opened(Lamp {
            product: 9999,
            cannot,
            ..Lamp::new()
        });
        assert_eq!(opened.shape, Shape::Point);
    }
}

/// It says no to the one question, so its silence to the other is an answer that got lost. As a bulb it
/// would be painted in one colour, and its picture would be gone.
#[test]
fn a_light_that_can_say_no_is_no_bulb_for_its_silence() {
    let matrix = Lamp {
        cannot: |kind| kind == 511,
        deaf_to: &[701],
        ..Lamp::matrix(9999, (1, 6, 4), &[])
    };
    assert_eq!(refused(matrix), Trouble::Silent);
    let strip = Lamp {
        product: 9999,
        cannot: |kind| kind == 701,
        deaf_to: &[511],
        ..Lamp::strip(20)
    };
    assert_eq!(refused(strip), Trouble::Silent);
}

/// Of five tiles one moves: the others are sent about twice a second. When all stand, all are sent with
/// each repeat.
#[test]
fn a_tile_that_stands_is_sent_seldom() {
    let (mut world, mut opened) = opened(Lamp::tiles(5));
    let film = |now: Duration| {
        let mut picture = vec![[0.0; 3]; 5 * 64];
        picture[70] = [(now.as_millis() % 200) as f32 / 200.0, 0.5, 0.0];
        Some(picture)
    };
    world.stream(&mut opened.lane, secs(1), film);
    let cells = |world: &World<Lamp>| world.sent.iter().filter(|(_, len)| *len == 558).count();
    world.sent.clear();
    world.stream(&mut opened.lane, secs(4), film);
    // 15 a second for the one, 2 for each of the others.
    let sent = cells(&world);
    assert!((80..=100).contains(&sent), "{sent}");

    world.stream(&mut opened.lane, secs(1), |_| None);
    world.sent.clear();
    world.stream(&mut opened.lane, secs(4), |_| None);
    assert_eq!(cells(&world), 4 * 5);
}

/// All lights of the brand share it: at 300 a second an access point has given up.
#[test]
fn no_more_than_250_messages_a_second_leave() {
    assert_eq!(1000 / Lifx::CARD.apart.as_millis(), 250);
}

/// The pace holds while the yes comes within two gaps, and a slow or silent light gets less.
#[test]
fn the_pace_follows_the_yes() {
    type Kind = (fn() -> Lamp, u64);
    let kinds: [Kind; 6] = [
        (Lamp::new, 33),
        (|| Lamp::strip(82), 50),
        (|| Lamp::strip(120), 83),
        (candle, 50),
        (|| Lamp::tiles(5), 67),
        (long_ceiling, 100),
    ];
    for (lamp, gap) in kinds {
        for delay in [12, 150, 900] {
            let (mut world, mut opened) = opened(lamp());
            assert_eq!(opened.pace.gap, ms(gap));
            world.delay = ms(delay);
            world.stream(&mut opened.lane, secs(2), moving(opened.shape.zones()));
            world.sent.clear();
            world.stream(&mut opened.lane, secs(10), moving(opened.shape.zones()));
            let mut frames: Vec<Duration> = world.sent.iter().map(|(at, _)| *at).collect();
            frames.dedup();
            // Two in each time the yes takes, or in the 250 ms after which it is given up.
            let most = 10_000 / gap;
            let expected = most.min(20_000 / delay.min(250));
            let sent = frames.len() as u64;
            assert!(
                (expected * 8 / 10..=expected + 5).contains(&sent),
                "{gap} ms, yes after {delay}: {sent} of {expected}"
            );
        }
    }
}
