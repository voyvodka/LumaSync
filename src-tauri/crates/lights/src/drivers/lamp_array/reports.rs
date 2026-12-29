//! Where a LampArray has its fields. The usages are fixed; the numbers of the reports, their widths and
//! how many lamps one of them takes are the device's own, and stand in its report descriptor.
use std::collections::BTreeMap;

const PAGE: u16 = 0x59;

const ARRAY: u16 = 0x02;
const REQUEST: u16 = 0x20;
const RESPONSE: u16 = 0x22;
const MULTI_UPDATE: u16 = 0x50;
const RANGE_UPDATE: u16 = 0x60;
const CONTROL: u16 = 0x70;

pub const LAMP_COUNT: u16 = 0x03;
pub const KIND: u16 = 0x07;
pub const MIN_INTERVAL: u16 = 0x08;
pub const LAMP_ID: u16 = 0x21;
pub const X: u16 = 0x23;
pub const Y: u16 = 0x24;
/// Red, green, blue and intensity.
pub const LEVELS: [u16; 4] = [0x28, 0x29, 0x2A, 0x2B];
pub const HAS_COLOURS: u16 = 0x2C;
pub const CHANNELS: [u16; 4] = [0x51, 0x52, 0x53, 0x54];
pub const FLAGS: u16 = 0x55;
pub const FIRST: u16 = 0x61;
pub const LAST: u16 = 0x62;
pub const AUTONOMOUS: u16 = 0x71;

/// No feature report comes near it. A descriptor may claim anything.
const MOST_BITS: usize = 4096 * 8;
const DEEPEST: usize = 32;

/// In bytes, the report's number included.
#[derive(Clone, Copy)]
pub struct Field {
    usage: u16,
    at: usize,
    len: usize,
}

impl Field {
    pub fn put(&self, report: &mut [u8], value: u32) {
        let bytes = value.to_le_bytes();
        if let Some(place) = report.get_mut(self.at..self.at + self.len) {
            place.copy_from_slice(&bytes[..self.len]);
        }
    }
}

pub struct Report {
    pub id: u8,
    pub len: usize,
    fields: Vec<Field>,
}

impl Report {
    fn field(&self, usage: u16, nth: usize) -> Option<Field> {
        let mut found = self.fields.iter().filter(|field| field.usage == usage);
        found.nth(nth).copied()
    }

    pub fn get(&self, report: &[u8], usage: u16) -> Option<u32> {
        let field = self.field(usage, 0)?;
        if report.first() != Some(&self.id) {
            return None;
        }
        let bytes = report.get(field.at..field.at + field.len)?;
        Some(
            bytes
                .iter()
                .rev()
                .fold(0, |v, byte| v << 8 | u32::from(*byte)),
        )
    }

    pub fn put(&self, report: &mut [u8], usage: u16, value: u32) {
        if let Some(field) = self.field(usage, 0) {
            field.put(report, value);
        }
    }

    pub fn begin(&self, out: &mut Vec<u8>) {
        out.clear();
        out.push(self.id);
        out.resize(self.len, 0);
    }

    pub fn with(&self, usage: u16, value: u32) -> Vec<u8> {
        let mut report = Vec::new();
        self.begin(&mut report);
        self.put(&mut report, usage, value);
        report
    }

    fn has(&self, usages: &[u16]) -> bool {
        usages.iter().all(|usage| self.field(*usage, 0).is_some())
    }
}

/// One lamp in a report that sets several.
pub struct Slot {
    pub lamp: Field,
    pub channels: [Field; 4],
}

pub struct Reports {
    pub array: Report,
    pub request: Report,
    pub response: Report,
    pub multi: Report,
    pub slots: Vec<Slot>,
    pub range: Option<Report>,
    /// Without it the device has no light of its own to go back to.
    pub control: Option<Report>,
}

/// What a descriptor sets until it says otherwise.
#[derive(Clone, Copy, Default)]
struct Globals {
    page: u16,
    bits: usize,
    count: usize,
    id: u8,
}

/// The feature reports of the LampArray page, by the collection each is in.
fn feature_reports(descriptor: &[u8]) -> Option<BTreeMap<u16, Report>> {
    let mut found: BTreeMap<u16, Report> = BTreeMap::new();
    // How far each report is filled, in bits.
    let mut filled: BTreeMap<u8, usize> = BTreeMap::new();
    let mut globals = Globals::default();
    let mut kept = Vec::new();
    let mut usages: Vec<(Option<u16>, u16)> = Vec::new();
    let mut inside: Vec<u16> = Vec::new();
    let mut at = 0;
    while let Some(prefix) = descriptor.get(at) {
        if *prefix == 0xFE {
            at += 3 + usize::from(*descriptor.get(at + 1)?);
            continue;
        }
        let size = [0, 1, 2, 4][usize::from(prefix & 3)];
        let data = descriptor.get(at + 1..at + 1 + size)?;
        let value = data
            .iter()
            .rev()
            .fold(0, |v, byte| v << 8 | u32::from(*byte));
        at += 1 + size;
        match prefix & 0xFC {
            0x04 => globals.page = value as u16,
            0x74 => globals.bits = value as usize,
            0x84 => globals.id = value as u8,
            0x94 => globals.count = value as usize,
            0xA4 if kept.len() < DEEPEST => kept.push(globals),
            0xB4 => globals = kept.pop()?,
            // Four bytes carry the page as well.
            0x08 => usages.push(((size == 4).then_some((value >> 16) as u16), value as u16)),
            0xA0 if inside.len() < DEEPEST => {
                let (page, usage) = usages.first().copied().unwrap_or((None, 0));
                let ours = page.unwrap_or(globals.page) == PAGE;
                inside.push(if ours { usage } else { 0 });
                usages.clear();
            }
            0xA0 | 0xA4 => return None,
            0xC0 => {
                inside.pop()?;
                usages.clear();
            }
            0xB0 => {
                let Globals {
                    page,
                    bits,
                    count,
                    id,
                } = globals;
                let start = *filled.entry(id).or_insert(8);
                let end = bits.checked_mul(count)?.checked_add(start)?;
                if end > MOST_BITS {
                    return None;
                }
                filled.insert(id, end);
                let within = inside.last().copied().unwrap_or(0);
                let report = found.entry(within).or_insert(Report {
                    id,
                    len: 0,
                    fields: Vec::new(),
                });
                // Whole bytes only, and the first array of a device that has several.
                let whole = start.is_multiple_of(8) && matches!(bits, 8 | 16 | 24 | 32);
                if report.id == id && whole {
                    for nth in 0..count {
                        // The last usage stands for all that follow.
                        let Some((own, usage)) = usages.get(nth).or(usages.last()) else {
                            break;
                        };
                        if own.unwrap_or(page) == PAGE {
                            report.fields.push(Field {
                                usage: *usage,
                                at: (start + nth * bits) / 8,
                                len: bits / 8,
                            });
                        }
                    }
                }
                usages.clear();
            }
            0x80 | 0x90 => usages.clear(),
            _ => {}
        }
    }
    for report in found.values_mut() {
        report.len = filled.get(&report.id)?.div_ceil(8);
    }
    Some(found)
}

impl Reports {
    /// `None`: this device cannot be driven as a LampArray.
    pub fn read(descriptor: &[u8]) -> Option<Self> {
        let mut found = feature_reports(descriptor)?;
        let mut take = |collection, usages: &[u16]| {
            let report = found.remove(&collection);
            report.filter(|report| report.id > 0 && report.has(usages))
        };
        let range = [FLAGS, FIRST, LAST].iter().chain(&CHANNELS).copied();
        let response = [LAMP_ID, HAS_COLOURS].iter().chain(&LEVELS).copied();
        let multi = take(MULTI_UPDATE, &[LAMP_COUNT, FLAGS])?;
        let slots = (0..).map_while(|nth| {
            let field = |usage| multi.field(usage, nth);
            let [r, g, b, i] = CHANNELS;
            Some(Slot {
                lamp: field(LAMP_ID)?,
                channels: [field(r)?, field(g)?, field(b)?, field(i)?],
            })
        });
        let slots: Vec<Slot> = slots.collect();
        if slots.is_empty() {
            return None;
        }
        Some(Self {
            array: take(ARRAY, &[LAMP_COUNT])?,
            request: take(REQUEST, &[LAMP_ID])?,
            response: take(RESPONSE, &response.collect::<Vec<_>>())?,
            range: take(RANGE_UPDATE, &range.collect::<Vec<_>>()),
            control: take(CONTROL, &[AUTONOMOUS]),
            multi,
            slots,
        })
    }
}
