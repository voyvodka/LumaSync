//! What several protocols do to bytes.

/// Two lower-case digits a byte, as an identity is written.
pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn sum(bytes: &[u8]) -> u8 {
    bytes.iter().fold(0, |sum, byte| sum.wrapping_add(*byte))
}

/// A HID report of 64 bytes for a device without ids: a zero in front, filled up behind.
pub fn report(part: &[u8], out: &mut Vec<u8>) {
    out.push(0);
    out.extend_from_slice(part);
    out.resize(1 + REPORT, 0);
}

/// What one of those holds.
pub const REPORT: usize = 64;
