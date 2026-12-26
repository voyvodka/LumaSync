use std::io::{self, Write};
use std::net::UdpSocket;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::config::SolidColorPayload;
use super::usb_output::{may_open_again, ActiveStrip, SolidHold, SolidUsbOutput, UsbOutputPlan};
use crate::commands::led_output::{
    ColorCorrectionConfig, LedColorOrder, LedOutputBridge, LedOutputError, LedPacketSender,
    PacketLeds, StripWire,
};
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};
use crate::models::strip_tape::StripTape;
use crate::test_wait::{wait_until as until, FAR_OFF};

const TICK: Duration = Duration::from_millis(20);
const FOUR_LEDS: (usize, StripTape) = (
    4,
    StripTape {
        leds: None,
        leds_per_meter: None,
        laps: None,
    },
);
/// More resends than can have piled up in the socket while this thread stood still.
const MANY: usize = 1_000;

fn receiver() -> (UdpSocket, WledSinkConfig) {
    let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
    socket.set_read_timeout(Some(FAR_OFF)).unwrap();
    let config = WledSinkConfig {
        ip: "127.0.0.1".parse().unwrap(),
        port: socket.local_addr().unwrap().port(),
        led_count: 4,
        protocol: WledProtocol::Drgb,
    };
    (socket, config)
}

fn colour(r: u8, g: u8, b: u8) -> SolidColorPayload {
    SolidColorPayload {
        r,
        g,
        b,
        brightness: 1.0,
        kelvin: None,
    }
}

fn next(socket: &UdpSocket) -> Vec<u8> {
    let mut datagram = [0u8; 512];
    let (len, _) = socket.recv_from(&mut datagram).expect("a held frame");
    datagram[..len].to_vec()
}

#[test]
fn a_held_frame_repeats_until_the_hold_is_dropped() {
    let (socket, config) = receiver();
    let hold = SolidHold::start_every(
        &config,
        ColorCorrectionConfig::default(),
        FOUR_LEDS,
        &colour(255, 0, 0),
        TICK,
    )
    .unwrap();

    let first = next(&socket);
    assert_eq!(next(&socket), first);
    assert_eq!(next(&socket), first);

    drop(hold);
    while socket
        .set_read_timeout(Some(TICK * 5))
        .and_then(|()| socket.recv_from(&mut [0u8; 512]))
        .is_ok()
    {}
    assert!(
        socket.recv_from(&mut [0u8; 512]).is_err(),
        "a dropped hold must not send again"
    );
}

#[test]
fn a_published_colour_is_what_the_next_resend_carries() {
    let (socket, config) = receiver();
    let hold = SolidHold::start_every(
        &config,
        ColorCorrectionConfig::default(),
        FOUR_LEDS,
        &colour(255, 0, 0),
        TICK,
    )
    .unwrap();
    let red = next(&socket);

    hold.handle()
        .publish(&colour(0, 0, 255), &ColorCorrectionConfig::default());

    let blue = std::iter::repeat_with(|| next(&socket))
        .take(MANY)
        .find(|frame| *frame != red)
        .expect("the published colour");
    assert_eq!(next(&socket), blue, "the new colour keeps being resent");
}

#[test]
fn a_published_correction_is_what_the_next_resend_carries() {
    let (socket, config) = receiver();
    let grey = colour(128, 128, 128);
    let hold = SolidHold::start_every(
        &config,
        ColorCorrectionConfig::default(),
        FOUR_LEDS,
        &grey,
        TICK,
    )
    .unwrap();
    // DRGB: a protocol byte and a timeout byte, then the pixels.
    assert_eq!(next(&socket)[2..], [56; 12]);

    let linear = ColorCorrectionConfig {
        gamma_r: 1.0,
        gamma_g: 1.0,
        gamma_b: 1.0,
        ..ColorCorrectionConfig::default()
    };
    hold.handle().publish(&grey, &linear);

    (0..MANY)
        .find(|_| next(&socket)[2..] == [128; 12])
        .expect("the published correction");
    assert_eq!(next(&socket)[2..], [128; 12], "and it stays");
}

/// The first frame of a colour and every one the hold repeats are the same bytes, dark colours and
/// low brightness included: rounded otherwise, a still colour would step half a second after it was
/// chosen.
#[test]
fn a_held_frame_is_the_frame_that_was_sent() {
    let (socket, config) = receiver();
    let dark = SolidColorPayload {
        brightness: 0.37,
        ..colour(31, 24, 52)
    };
    let correction = ColorCorrectionConfig {
        kelvin: 4000,
        saturation: 1.4,
        ..ColorCorrectionConfig::default()
    };
    let strip = ActiveStrip {
        plan: UsbOutputPlan::Wled(config),
        layout: None,
        led_count: 4,
        wire: StripWire::default(),
        color_order: LedColorOrder::default(),
    };
    let bridge = LedOutputBridge::from_sender(Arc::new(NoPort));
    SolidUsbOutput::for_strip(&bridge, &strip)
        .send(&dark, &correction)
        .unwrap();
    let first = next(&socket);
    assert!(first[2..].chunks(3).all(|led| led == &first[2..5]));

    let _hold = SolidHold::start_every(&config, correction, FOUR_LEDS, &dark, TICK).unwrap();
    for _ in 0..3 {
        assert_eq!(next(&socket), first);
    }
}

struct NoPort;

impl LedPacketSender for NoPort {
    fn send(&self, _port_name: &str, _packet: &[u8]) -> Result<(), LedOutputError> {
        unreachable!("nothing here is on a serial port")
    }

    fn disconnect_session(&self, _port_name: &str) {}
}

/// Serial ports that count, and refuse a write while there are `refusals` left.
#[derive(Default)]
struct Ports {
    opens: AtomicUsize,
    writes: AtomicUsize,
    refused: AtomicUsize,
    refusals: AtomicUsize,
}

struct Port(Arc<Ports>);

impl Write for Port {
    fn write(&mut self, packet: &[u8]) -> io::Result<usize> {
        let one_less = |left: usize| left.checked_sub(1);
        let refusals = &self.0.refusals;
        if refusals
            .try_update(Ordering::SeqCst, Ordering::SeqCst, one_less)
            .is_ok()
        {
            self.0.refused.fetch_add(1, Ordering::SeqCst);
            return Err(io::Error::other("the device does not answer"));
        }
        self.0.writes.fetch_add(1, Ordering::SeqCst);
        Ok(packet.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// A colour held on a serial strip, sent once.
fn held_on_a_port() -> (Arc<Ports>, LedOutputBridge, SolidHold) {
    let ports = Arc::<Ports>::default();
    let opened = Arc::clone(&ports);
    let bridge = LedOutputBridge::with_serial_writer_for_tests(move |_| {
        opened.opens.fetch_add(1, Ordering::SeqCst);
        Ok(Box::new(Port(Arc::clone(&opened))))
    });
    let hold = held_over(&bridge);
    (ports, bridge, hold)
}

fn held_over(bridge: &LedOutputBridge) -> SolidHold {
    let strip = ActiveStrip {
        plan: UsbOutputPlan::Serial("COM1".into()),
        layout: None,
        led_count: 4,
        wire: StripWire::default(),
        color_order: LedColorOrder::default(),
    };
    let output = SolidUsbOutput::for_strip(bridge, &strip);
    let (red, correction) = (colour(255, 0, 0), ColorCorrectionConfig::default());
    output.send(&red, &correction).unwrap();
    SolidHold::start_at(&output, correction, &red, TICK).unwrap()
}

/// Until `count` has gone up by three: long enough for a tick that would have done something else.
fn three_more(count: &AtomicUsize, what: &str) {
    let from = count.load(Ordering::SeqCst);
    until(what, || count.load(Ordering::SeqCst) >= from + 3);
}

fn five_more_repeats(hold: &SolidHold) {
    let from = hold.repeats();
    until("the hold stands still", || hold.repeats() >= from + 5);
}

#[test]
fn a_repeat_that_fails_opens_the_port_once_more() {
    let (ports, _bridge, _hold) = held_on_a_port();
    three_more(&ports.writes, "it is not repeated");
    ports.refusals.store(1, Ordering::SeqCst);
    until("nothing was refused", || {
        ports.refused.load(Ordering::SeqCst) == 1
    });
    three_more(&ports.writes, "nothing is repeated after a failure");
    assert_eq!(ports.opens.load(Ordering::SeqCst), 2);
}

#[test]
fn a_hold_opens_a_port_once_a_minute_at_most() {
    let opened = Instant::now();
    assert!(may_open_again(None, opened));
    for (later, may) in [(0, false), (59, false), (60, true)] {
        let now = opened + Duration::from_secs(later);
        assert_eq!(may_open_again(Some(opened), now), may, "{later} s");
    }
}

/// Every open resets the board: one that fails again right after is left alone.
#[test]
fn a_port_that_keeps_failing_is_not_opened_again_and_again() {
    let (ports, _bridge, hold) = held_on_a_port();
    ports.refusals.store(usize::MAX, Ordering::SeqCst);
    until("it was not opened once more", || {
        ports.refused.load(Ordering::SeqCst) == 2
    });
    five_more_repeats(&hold);
    assert_eq!(ports.opens.load(Ordering::SeqCst), 2);
}

/// The port fails once, and the driver hangs in the open after it.
#[test]
fn a_hold_whose_port_hangs_in_its_open_keeps_nobody_waiting() {
    let ports = Arc::<Ports>::default();
    let gate = Arc::new(Mutex::new(()));
    let shut = gate.lock().unwrap();
    let (opened, passes) = (Arc::clone(&ports), Arc::clone(&gate));
    let bridge = LedOutputBridge::with_serial_writer_for_tests(move |_| {
        if opened.opens.fetch_add(1, Ordering::SeqCst) > 0 {
            drop(passes.lock());
        }
        Ok(Box::new(Port(Arc::clone(&opened))))
    });
    let hold = held_over(&bridge);
    ports.refusals.store(1, Ordering::SeqCst);
    until("it was not opened once more", || {
        ports.opens.load(Ordering::SeqCst) == 2
    });
    let handle = hold.handle();
    let next = std::thread::spawn(move || {
        // A step of a drag, and then the next mode.
        handle.publish(&colour(0, 0, 255), &ColorCorrectionConfig::default());
        drop(hold);
    });
    until("the hold waits for the driver", || next.is_finished());
    next.join().unwrap();
    let wrote = ports.writes.load(Ordering::SeqCst);
    drop(shut);
    until("the open never ended", || {
        bridge
            .repeat_packet("COM1", &[7], PacketLeds::default())
            .is_ok_and(|repeated| repeated)
    });
    until("nothing can be written to it", || {
        ports.writes.load(Ordering::SeqCst) > wrote
    });
    assert_eq!(
        ports.writes.load(Ordering::SeqCst),
        wrote + 1,
        "the hold went on after its end"
    );
}

#[test]
fn a_port_that_was_unplugged_is_left_closed_by_the_hold() {
    let (ports, bridge, hold) = held_on_a_port();
    three_more(&ports.writes, "it is not repeated");
    bridge.port_lost("COM1");
    five_more_repeats(&hold);
    assert_eq!(ports.opens.load(Ordering::SeqCst), 1);
}
