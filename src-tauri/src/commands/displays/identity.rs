//! What names a monitor: the system's name for it, and what it says of itself in its EDID. No system
//! calls, so all of it is tested as tables on every platform.

/// What names one monitor.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct DisplayIdentity {
    /// The system's stable name for this monitor on this connection.
    pub key: String,
    /// Maker and product, "AUS2787": the same for every unit of a model. `None` when the monitor
    /// could not be asked.
    pub model: Option<String>,
    /// This very monitor, 16 hex digits. `None` when it names no serial number.
    pub unit: Option<String>,
}

/// What a monitor says of itself in the first block of its EDID.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Edid {
    pub model: String,
    pub unit: Option<String>,
    pub name: Option<String>,
}

const EDID_BLOCK: usize = 128;
const EDID_HEADER: [u8; 8] = [0, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0];
const DESCRIPTORS: [usize; 4] = [54, 72, 90, 108];
const SERIAL_TEXT: u8 = 0xFF;
const NAME_TEXT: u8 = 0xFC;

impl Edid {
    // macOS answers the same facts through calls of its own.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub(super) fn parse(bytes: &[u8]) -> Option<Self> {
        let block = bytes.get(..EDID_BLOCK)?;
        if block[..8] != EDID_HEADER {
            return None;
        }
        let text = |tag: u8| {
            DESCRIPTORS.iter().find_map(|&at| {
                let descriptor = &block[at..at + 18];
                (descriptor[..3] == [0, 0, 0] && descriptor[3] == tag)
                    .then(|| descriptor_text(&descriptor[5..]))
                    .flatten()
            })
        };
        let serial = u32::from_le_bytes([block[12], block[13], block[14], block[15]]);
        Some(Self {
            model: model_of(
                u16::from_be_bytes([block[8], block[9]]),
                u16::from_le_bytes([block[10], block[11]]),
            )?,
            unit: unit_of(serial, text(SERIAL_TEXT).as_deref(), [block[16], block[17]]),
            name: text(NAME_TEXT),
        })
    }
}

/// Thirteen characters, ended early by a line feed and padded with blanks.
fn descriptor_text(field: &[u8]) -> Option<String> {
    let end = field
        .iter()
        .position(|&byte| byte == b'\n' || byte == 0)
        .unwrap_or(field.len());
    let text: String = field[..end]
        .iter()
        .filter(|byte| (0x20..0x7F).contains(*byte))
        .map(|&byte| char::from(byte))
        .collect();
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// "AUS2787", from the maker's three packed letters and the product number. `None` when the letters
/// are none.
pub(super) fn model_of(maker: u16, product: u16) -> Option<String> {
    let letters = [maker >> 10, maker >> 5, maker]
        .iter()
        .map(|packed| match (packed & 0x1F) as u8 {
            letter @ 1..=26 => Some(char::from(b'A' + letter - 1)),
            _ => None,
        })
        .collect::<Option<String>>()?;
    Some(format!("{letters}{product:04X}"))
}

/// Values makers leave in the numeric serial of every unit.
fn is_no_serial(number: u32) -> bool {
    matches!(number, 0 | 0x0101_0101 | u32::MAX)
}

/// `None` when neither serial says anything. Not a hash of the whole EDID, which a monitor may word
/// differently on its HDMI and its DisplayPort.
pub(super) fn unit_of(serial: u32, text: Option<&str>, made: [u8; 2]) -> Option<String> {
    let text = text.filter(|text| text.chars().any(|c| c != '0'));
    if text.is_none() && is_no_serial(serial) {
        return None;
    }
    let bytes = serial
        .to_le_bytes()
        .into_iter()
        .chain(made)
        .chain(text.unwrap_or_default().bytes());
    Some(format!("{:016x}", fnv1a(bytes)))
}

/// FNV-1a, 64 bits. Saved, so it may never change: std's hasher makes no such promise.
fn fnv1a(bytes: impl Iterator<Item = u8>) -> u64 {
    bytes.fold(0xCBF2_9CE4_8422_2325, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01B3)
    })
}
