//! The serial budget: what a frame costs on the wire and how fast the
//! link can carry it.

use super::wire::{frame_wire_bytes, link_max_fps, DEFAULT_SERIAL_BAUD, LED_FRAME_HEADER_BYTES};

#[test]
fn frame_wire_bytes_counts_header_for_both_chip_widths() {
    // LumaSync v1: 2 magic + 1 brightness + 2 count LE + payload + 1 XOR.
    assert_eq!(frame_wire_bytes(60, 3), 186);
    assert_eq!(frame_wire_bytes(60, 4), 246);
    assert_eq!(frame_wire_bytes(0, 3), LED_FRAME_HEADER_BYTES);
}

/// A 164-LED strip runs at 23 fps and that is the wire, not the software.
///
/// This number has been read as a pipeline shortfall more than once, and
/// the proposed fixes — moving the sink write off the capture thread,
/// splitting the frame across two channels — were aimed at a bottleneck
/// that is not there. `164 * 3 + 6 = 498` bytes against 11 520 B/s is
/// 23.1 fps exactly. The link is full. Nothing above it is slow.
///
/// Raising it means raising the baud rate, which the board's firmware decides:
/// an Adalight sketch can be built for another one and picked for it, and a
/// LumaSync v1 firmware listens at this one alone.
#[test]
fn a_164_led_strip_is_capped_by_the_link_at_23_fps() {
    assert_eq!(frame_wire_bytes(164, 3), 498);
    let ceiling = link_max_fps(164, 3, DEFAULT_SERIAL_BAUD);
    assert!(
        (23.0..24.0).contains(&ceiling),
        "expected the 115 200-baud ceiling near 23 fps, got {ceiling}"
    );
}
