use std::cell::Cell;

use lights::driver::*;
use lights::drivers::lifx::Lifx;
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
        // One that is off gets no order about an effect, so there it is lost.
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

fn bytes_of(hex: &str) -> Vec<u8> {
    let digits = |at: usize| u8::from_str_radix(&hex[at..at + 2], 16).unwrap();
    (0..hex.len()).step_by(2).map(digits).collect()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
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
