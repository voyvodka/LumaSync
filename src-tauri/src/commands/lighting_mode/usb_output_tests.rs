use std::io::{self, Write};
use std::net::UdpSocket;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::config::SolidColorPayload;
use super::usb_output::{may_open_again, ActiveStrip, SolidHold, SolidUsbOutput, UsbOutputPlan};
use crate::commands::led_output::{
    ColorCorrectionConfig, LedColorOrder, LedOutputBridge, LedOutputError, LedPacketSender,
    StripWire,
};
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};

const TICK: Duration = Duration::from_millis(20);

fn receiver() -> (UdpSocket, WledSinkConfig) {
    let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
    socket
        .set_read_timeout(Some(Duration::from_millis(500)))
        .unwrap();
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
        4,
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
        4,
        &colour(255, 0, 0),
        TICK,
    )
    .unwrap();
    let red = next(&socket);

    hold.handle()
        .publish(&colour(0, 0, 255), &ColorCorrectionConfig::default());

    let blue = (0..10)
        .map(|_| next(&socket))
        .find(|frame| *frame != red)
        .expect("the published colour within a few ticks");
    assert_eq!(next(&socket), blue, "the new colour keeps being resent");
}

#[test]
fn a_published_correction_is_what_the_next_resend_carries() {
    let (socket, config) = receiver();
    let grey = colour(128, 128, 128);
    let hold =
        SolidHold::start_every(&config, ColorCorrectionConfig::default(), 4, &grey, TICK).unwrap();
    // DRGB: a protocol byte and a timeout byte, then the pixels.
    assert_eq!(next(&socket)[2..], [56; 12]);

    let linear = ColorCorrectionConfig {
        gamma_r: 1.0,
        gamma_g: 1.0,
        gamma_b: 1.0,
        ..ColorCorrectionConfig::default()
    };
    hold.handle().publish(&grey, &linear);

    (0..10)
        .find(|_| next(&socket)[2..] == [128; 12])
        .expect("the published correction within a few resends");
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

    let _hold = SolidHold::start_every(&config, correction, 4, &dark, TICK).unwrap();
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
    let strip = ActiveStrip {
        plan: UsbOutputPlan::Serial("COM1".into()),
        layout: None,
        led_count: 4,
        wire: StripWire::default(),
        color_order: LedColorOrder::default(),
    };
    let output = SolidUsbOutput::for_strip(&bridge, &strip);
    let (red, correction) = (colour(255, 0, 0), ColorCorrectionConfig::default());
    output.send(&red, &correction).unwrap();
    let hold = SolidHold::start_at(&output, correction, &red, TICK).unwrap();
    (ports, bridge, hold)
}

/// Until `count` has gone up by three: long enough for a tick that would have done something else.
fn three_more(count: &AtomicUsize, what: &str) {
    let from = count.load(Ordering::SeqCst);
    let deadline = Instant::now() + Duration::from_secs(20);
    while count.load(Ordering::SeqCst) < from + 3 {
        assert!(Instant::now() < deadline, "{what}");
        std::thread::sleep(Duration::from_millis(1));
    }
}

#[test]
fn a_repeat_that_fails_opens_the_port_once_more() {
    let (ports, _bridge, _hold) = held_on_a_port();
    three_more(&ports.writes, "it is not repeated");
    ports.refusals.store(1, Ordering::SeqCst);
    while ports.refused.load(Ordering::SeqCst) < 1 {
        std::thread::sleep(Duration::from_millis(1));
    }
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
    let deadline = Instant::now() + Duration::from_secs(20);
    while ports.refused.load(Ordering::SeqCst) < 2 {
        assert!(Instant::now() < deadline, "it was not opened once more");
        std::thread::sleep(Duration::from_millis(1));
    }
    let looks = hold.repeats();
    while hold.repeats() < looks + 5 {
        std::thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(ports.opens.load(Ordering::SeqCst), 2);
}

#[test]
fn a_port_that_was_unplugged_is_left_closed_by_the_hold() {
    let (ports, bridge, hold) = held_on_a_port();
    three_more(&ports.writes, "it is not repeated");
    bridge.port_lost("COM1");
    let looks = hold.repeats();
    while hold.repeats() < looks + 5 {
        std::thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(ports.opens.load(Ordering::SeqCst), 1);
}
