//! Tiles, candles, ceilings: a grid of cells, 64 of them a message. A Tile chain is up to five grids
//! behind one address.
use std::cell::RefCell;

use super::products::{Face, Turns};
use super::{colours, word, Colour, Frames, Talk, BLACK};
use crate::driver::{Outcome, Trouble};
use crate::shape::Cell;

const GET_CHAIN: u16 = 701;
const STATE_CHAIN: u16 = 702;
const GET_CELLS: u16 = 707;
const STATE_CELLS: u16 = 711;
const SET_CELLS: u16 = 715;
const COPY: u16 = 716;

const PER_MESSAGE: usize = 64;
/// Far more than any has: what is read and sent is made from an answer.
const MOST_CELLS: usize = 256;
const MOST_TILES: usize = 16;
/// Bytes one tile takes in the answer about the chain.
const RECORD: usize = 55;

/// The buffer a light shows, and one that it does not.
const SHOWN: u8 = 0;
const HIDDEN: u8 = 1;

/// While others move, a tile that stands is sent this often after it changed and then once in so many
/// frames, which is half a second for a chain. When all stand, all are sent.
const AFTER_A_CHANGE: u8 = 3;
const ONCE_IN: u8 = 8;

pub struct Tile {
    size: Size,
    has_hidden: bool,
    /// The cells with an LED, in the order of the picture.
    lit: Vec<usize>,
    /// The second cell gets what the first has: one of the two lights the tip of a Candle.
    tip: bool,
    /// As last sent, and for how many frames it has been the same.
    cells: Vec<Colour>,
    age: u8,
}

#[derive(Clone, Copy, PartialEq)]
struct Size {
    width: usize,
    height: usize,
}

impl Size {
    fn cells(self) -> usize {
        self.width * self.height
    }

    /// Whole rows that fit one message.
    fn rows(self) -> usize {
        PER_MESSAGE / self.width
    }
}

struct Record {
    size: Size,
    buffers: u8,
    gravity: [i32; 3],
    /// Its middle, in widths of a tile.
    place: (f32, f32),
}

impl Record {
    fn read(record: &[u8]) -> Option<Self> {
        let axis = |at: usize| Some(i32::from(word(record, at)? as i16));
        let place = |at: usize| {
            let bytes = record.get(at..at + 4)?;
            Some(f32::from_le_bytes(bytes.try_into().ok()?))
        };
        let size = Size {
            width: usize::from(*record.get(16)?),
            height: usize::from(*record.get(17)?),
        };
        let sound =
            (1..=PER_MESSAGE).contains(&size.width) && (1..=MOST_CELLS).contains(&size.cells());
        sound.then_some(())?;
        Some(Self {
            size,
            buffers: *record.get(18)?,
            gravity: [axis(0)?, axis(2)?, axis(4)?],
            place: (place(8)?, place(12)?),
        })
    }
}

/// `None`: it said something else than a chain of equal tiles.
fn chain(payload: &[u8]) -> Option<Vec<Record>> {
    let count = usize::from(*payload.get(1 + MOST_TILES * RECORD)?);
    (1..=MOST_TILES).contains(&count).then_some(())?;
    let records = payload[1..].chunks(RECORD).take(count).map(Record::read);
    let records: Vec<Record> = records.collect::<Option<_>>()?;
    let equal = records.iter().all(|tile| tile.size == records[0].size);
    equal.then_some(records)
}

/// Quarter turns to the left, seen from the front. The largest axis decides, and one that lies flat has
/// none.
fn quarters(turns: Turns, [x, y, z]: [i32; 3]) -> u8 {
    let (ax, ay, az) = (x.abs(), y.abs(), z.abs());
    let (along_x, along_z) = (ax > ay && ax > az, az > ax && az > ay);
    match turns {
        Turns::Tile if along_x => [1, 3][usize::from(x > 0)],
        Turns::Tile if !along_z && y > 0 => 2,
        Turns::Luna if along_x && x > 0 => 2,
        Turns::Luna if along_z => [3, 1][usize::from(z > 0)],
        _ => 0,
    }
}

/// The middles as the user arranged them in the vendor's app. Tiles nobody arranged lie on each other,
/// and are taken as a row.
fn places(records: &[Record]) -> Vec<(f32, f32)> {
    let is_near = |place: (f32, f32)| place.0.abs() < 50.0 && place.1.abs() < 50.0;
    let is_arranged = |(at, tile): (usize, &Record)| {
        let (x, y) = tile.place;
        let is_beside =
            |other: &Record| (x - other.place.0).abs() >= 0.8 || (y - other.place.1).abs() >= 0.8;
        is_near(tile.place) && records[..at].iter().all(is_beside)
    };
    if records.len() > 1 && records.iter().enumerate().all(is_arranged) {
        records.iter().map(|tile| tile.place).collect()
    } else {
        (0..records.len()).map(|at| (at as f32, 0.0)).collect()
    }
}

/// The tiles, and where each lit cell is.
pub fn read(talk: &mut Talk, face: Face) -> Outcome<(Vec<Tile>, Vec<Cell>)> {
    let records = talk.ask((GET_CHAIN, STATE_CHAIN), &[], |payload| {
        Some(chain(payload))
    })?;
    let records = records.ok_or(Trouble::Garbled("tiles"))?;
    let pitch = face.millimetres / 1000.0;
    let mut places_of_cells = vec![];
    let mut tiles = vec![];
    for (record, middle) in records.iter().zip(places(&records)) {
        let Size { width, height } = record.size;
        let lit: Vec<usize> = (0..record.size.cells())
            .filter(|cell| !face.unlit.contains(cell))
            .collect();
        let quarters = quarters(face.turns, record.gravity);
        places_of_cells.extend(lit.iter().map(|cell| {
            let x = (cell % width) as f32 - (width - 1) as f32 / 2.0;
            let y = (height - 1) as f32 / 2.0 - (cell / width) as f32;
            let (x, y) = match quarters {
                1 => (-y, x),
                2 => (-x, -y),
                3 => (y, -x),
                _ => (x, y),
            };
            Cell {
                x: (middle.0 * width as f32 + x) * pitch,
                y: (middle.1 * width as f32 + y) * pitch,
                size: pitch,
            }
        }));
        tiles.push(Tile {
            size: record.size,
            has_hidden: record.buffers > HIDDEN,
            lit,
            tip: face.tip,
            cells: vec![BLACK; record.size.cells()],
            age: 0,
        });
    }
    Ok((tiles, places_of_cells))
}

/// What each tile shows, cells without an LED too. Every tile of a chain answers the one question.
pub fn shown(talk: &mut Talk, tiles: &[Tile]) -> Outcome<Vec<Vec<Colour>>> {
    let size = tiles[0].size;
    let mut shown = vec![vec![]; tiles.len()];
    for from in (0..size.height).step_by(size.rows()) {
        let cells = size.width * size.rows().min(size.height - from);
        let parts = RefCell::new(vec![None; tiles.len()]);
        let question = [0, tiles.len() as u8, SHOWN, 0, from as u8, size.width as u8];
        let parts = talk.ask((GET_CELLS, STATE_CELLS), &question, |payload| {
            let ours = payload.get(2..5)? == &question[3..];
            let part = colours(payload.get(5..)?).get(..cells).filter(|_| ours)?;
            let mut parts = parts.borrow_mut();
            *parts.get_mut(usize::from(payload[0]))? = Some(part.to_vec());
            parts.iter().cloned().collect::<Option<Vec<_>>>()
        })?;
        for (tile, part) in shown.iter_mut().zip(parts) {
            tile.extend(part);
        }
    }
    Ok(shown)
}

/// The messages that write one tile: from which row on, and the cells.
fn parts(cells: &[Colour], width: usize) -> impl Iterator<Item = (usize, &[Colour])> {
    let rows = PER_MESSAGE / width;
    let parts = cells.chunks(rows * width).enumerate();
    parts.map(move |(part, cells)| (part * rows, cells))
}

fn payload(
    out: &mut Vec<u8>,
    (tile, buffer): (usize, u8),
    (from, cells): (usize, &[Colour]),
    width: usize,
    fade: u32,
) {
    out.extend([tile as u8, 1, buffer, 0, from as u8, width as u8]);
    out.extend(fade.to_le_bytes());
    out.extend(cells.as_flattened());
    out.resize(out.len() + (PER_MESSAGE - cells.len()) * 8, 0);
}

impl Tile {
    fn paint(&mut self, picture: &mut impl Iterator<Item = Colour>) {
        let mut changed = false;
        for (cell, colour) in self.lit.iter().zip(picture) {
            changed |= self.cells[*cell] != colour;
            self.cells[*cell] = colour;
        }
        if self.tip && self.cells.len() > 1 {
            self.cells[1] = self.cells[0];
        }
        self.age = if changed { 0 } else { self.age.wrapping_add(1) };
    }

    /// A light runs one fade a tile, and the next message to that tile stops it where it is. So a tile of
    /// several messages is written where nobody sees it, and one more shows it.
    fn send(&self, frames: &mut Frames, at: usize, last: bool, fade: u32) {
        let Size { width, height } = self.size;
        let whole = self.cells.len() <= PER_MESSAGE;
        let hide = !whole && self.has_hidden;
        let buffer = if hide { HIDDEN } else { SHOWN };
        for (from, cells) in parts(&self.cells, width) {
            let ends = last && !hide && from + self.size.rows() >= height;
            let fade = if whole { fade } else { 0 };
            frames.send(SET_CELLS, ends, |out| {
                payload(out, (at, buffer), (from, cells), width, fade);
            });
        }
        if hide {
            frames.send(COPY, last, |out| {
                out.extend([at as u8, 1, HIDDEN, SHOWN, 0, 0, 0, 0]);
                out.extend([width as u8, height as u8]);
                out.extend(fade.to_le_bytes());
                out.push(0);
            });
        }
    }
}

pub fn frame(
    frames: &mut Frames,
    tiles: &mut [Tile],
    mut picture: impl Iterator<Item = Colour>,
    fade: u32,
) {
    for tile in tiles.iter_mut() {
        tile.paint(&mut picture);
    }
    let stands = |tile: &Tile| tile.age >= AFTER_A_CHANGE;
    let all_stand = tiles.iter().all(stands);
    let is_sent = |tile: &Tile| all_stand || !stands(tile) || tile.age.is_multiple_of(ONCE_IN);
    let last = tiles.iter().rposition(is_sent);
    // Nobody has seen how a chain fades: each tile gets its message a little later than the one before.
    let fade = if tiles.len() > 1 { 0 } else { fade };
    for (at, tile) in tiles.iter().enumerate().filter(|(_, tile)| is_sent(tile)) {
        tile.send(frames, at, Some(at) == last, fade);
    }
}

pub fn put_back(talk: &mut Talk, width: usize, tiles: &[Vec<Colour>]) -> Outcome<()> {
    if !(1..=PER_MESSAGE).contains(&width) {
        return Ok(());
    }
    for (at, cells) in tiles.iter().enumerate() {
        for part in parts(cells, width) {
            talk.order(SET_CELLS, |out| payload(out, (at, SHOWN), part, width, 0))?;
        }
    }
    Ok(())
}

pub fn width(tiles: &[Tile]) -> usize {
    tiles[0].size.width
}

/// Between two frames, in milliseconds.
pub fn gap(tiles: &[Tile]) -> u64 {
    match tiles {
        [tile] if tile.cells.len() <= PER_MESSAGE => 50,
        [_] => 100,
        _ => 67,
    }
}
