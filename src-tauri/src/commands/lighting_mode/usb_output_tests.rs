use std::io::{self, Write};
use std::net::UdpSocket;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::config::SolidColorPayload;
use super::usb_output::{may_open_again, ActiveStrip, SolidHold, SolidUsbOutput, UsbOutputPlan};
use crate::commands::led_output::{
    ColorCorrectionConfig, FirmwareProfile, LedChipType, LedColorOrder, LedOutputBridge,
    LedOutputError, LedPacketSender, PacketLeds, StripWire,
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
        painted: None,
    }
}

fn next(socket: &UdpSocket) -> Vec<u8> {
    let mut datagram = [0u8; 1500];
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
        id: None,
        plan: UsbOutputPlan::Wled(config),
        layout: Some(serde_json::from_value(super::calibration_for_tests()).unwrap()),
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

/// What the LEDs of a datagram draw together, each colour 20 mA at full.
fn draws_ma(datagram: &[u8]) -> f32 {
    let steps: u32 = datagram[2..].iter().map(|byte| u32::from(*byte)).sum();
    steps as f32 * 20.0 / 255.0
}

/// By the datagrams: the first of a Solid, what its hold sends again, and those of Ambilight.
#[test]
fn a_wled_device_without_a_layout_keeps_to_the_limit_whatever_sends_to_it() {
    let _guard = super::test_support::worker_test_guard();
    let (socket, config) = receiver();
    let config = WledSinkConfig {
        led_count: 120,
        ..config
    };
    let correction = ColorCorrectionConfig::default();
    let within = |what: &str| {
        let sent = next(&socket);
        assert_eq!(sent.len(), 2 + 3 * 120, "{what}");
        let ma = draws_ma(&sent);
        assert!(ma > 300.0 && ma <= 400.0, "{what}: {ma}");
    };
    let strip = ActiveStrip {
        id: None,
        plan: UsbOutputPlan::Wled(config),
        layout: None,
        led_count: 120,
        wire: StripWire::default(),
        color_order: LedColorOrder::default(),
    };
    let bridge = LedOutputBridge::from_sender(Arc::new(NoPort));
    let output = SolidUsbOutput::for_strip(&bridge, &strip);
    let white = colour(255, 255, 255);
    output.send(&white, &correction).unwrap();
    within("Solid");
    let hold = SolidHold::start_at(&output, correction.clone(), &white, TICK).unwrap();
    within("its hold");
    within("its hold");
    drop(hold);

    let (socket_of_the_run, config_of_the_run) = receiver();
    let config = WledSinkConfig {
        led_count: 120,
        ..config_of_the_run
    };
    let frame = crate::commands::ambilight_capture::CapturedFrame::new(4, 4, vec![[255; 3]; 16]);
    let worker = super::worker::start_ambilight_worker(
        bridge.clone(),
        vec![super::strip_set::StripSpec {
            plan: Some(UsbOutputPlan::Wled(config)),
            layout: None,
            wire: StripWire::default(),
            correction,
            color_order: None,
        }],
        super::live::AmbilightLiveSettings::new(1.0, false, 0.35, 1.0),
        Box::new(super::test_support::StillFrame::new(frame)),
        crate::commands::runtime_telemetry::SharedRuntimeTelemetry::default(),
        None,
        None,
        None,
        super::live::RoomGeometryLive::new(None),
        super::worker::WorkerPacing::live(Duration::from_millis(5)),
    )
    .unwrap();
    for _ in 0..3 {
        let sent = next(&socket_of_the_run);
        assert_eq!(sent.len(), 2 + 3 * 120);
        let ma = draws_ma(&sent);
        assert!(ma > 300.0 && ma <= 400.0, "Ambilight: {ma}");
    }
    worker.stop();
}

/// Keeps every packet, as a port that takes them all.
#[derive(Default)]
struct Kept(Mutex<Vec<Vec<u8>>>);

impl LedPacketSender for Kept {
    fn send(&self, _port_name: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        self.0.lock().unwrap().push(packet.to_vec());
        Ok(())
    }

    fn disconnect_session(&self, _port_name: &str) {}
}

fn painted(payload: &SolidColorPayload, stretches: serde_json::Value) -> SolidColorPayload {
    let mut payload = serde_json::to_value(payload).unwrap();
    payload["painted"] = serde_json::json!({ "desk": stretches });
    serde_json::from_value(payload).unwrap()
}

fn desk(plan: UsbOutputPlan, leds: usize, wire: StripWire) -> ActiveStrip {
    ActiveStrip {
        id: Some("desk".into()),
        plan,
        layout: Some(serde_json::from_value(super::calibration_for_tests()).unwrap()),
        led_count: leds,
        wire,
        color_order: LedColorOrder::Grb,
    }
}

/// Painted in the colour everybody has, a strip is sent the very bytes it was sent before one could paint: on every
/// wire, and to a WLED device.
#[test]
fn a_painting_in_the_colour_of_all_changes_no_byte() {
    let big = SolidColorPayload {
        brightness: 0.37,
        ..colour(201, 24, 90)
    };
    let own = serde_json::json!([
        { "from": 0, "to": 4000, "r": 201, "g": 24, "b": 90 },
        { "from": 7000, "to": 9000, "r": 201, "g": 24, "b": 90 },
    ]);
    let same = painted(&big, own);
    let correction = ColorCorrectionConfig {
        kelvin: 4000,
        saturation: 1.4,
        ..ColorCorrectionConfig::default()
    };
    for profile in [FirmwareProfile::LumaSyncV1, FirmwareProfile::Adalight] {
        for chip in [LedChipType::Ws2812bGrb, LedChipType::Sk6812Rgbw] {
            let kept = Arc::<Kept>::default();
            let bridge = LedOutputBridge::from_sender(kept.clone());
            let plan = UsbOutputPlan::Serial("COM1".into());
            let strip = desk(plan, 60, StripWire::of(profile, chip));
            let output = SolidUsbOutput::for_strip(&bridge, &strip);
            output.send(&big, &correction).unwrap();
            output.send(&same, &correction).unwrap();
            let kept = kept.0.lock().unwrap();
            assert_eq!(kept[0], kept[1], "{profile:?} {chip:?}");
        }
    }
    let (socket, config) = receiver();
    let bridge = LedOutputBridge::from_sender(Arc::new(NoPort));
    let strip = desk(UsbOutputPlan::Wled(config), 4, StripWire::default());
    let output = SolidUsbOutput::for_strip(&bridge, &strip);
    output.send(&big, &correction).unwrap();
    let before = next(&socket);
    output.send(&same, &correction).unwrap();
    assert_eq!(next(&socket), before);
}

/// Thirty per cent of a colour is thirty of its light, and not of the code before its gamma. The one brightness byte
/// of a frame cannot say it, so the pixels take all of it, and the LEDs beside it are as bright as they were.
#[test]
fn a_share_of_the_brightness_is_a_share_of_the_light() {
    let big = SolidColorPayload {
        brightness: 0.5,
        ..colour(200, 200, 200)
    };
    let own =
        serde_json::json!([{ "from": 0, "to": 5000, "r": 200, "g": 200, "b": 200, "share": 30 }]);
    let kept = Arc::<Kept>::default();
    let bridge = LedOutputBridge::from_sender(kept.clone());
    let strip = desk(
        UsbOutputPlan::Serial("COM1".into()),
        4,
        StripWire::default(),
    );
    let correction = ColorCorrectionConfig::default();
    SolidUsbOutput::for_strip(&bridge, &strip)
        .send(&painted(&big, own), &correction)
        .unwrap();
    let packet = kept.0.lock().unwrap()[0].clone();
    assert_eq!(packet[2], 255, "the brightness of the frame");
    let light = (200.0f32 / 255.0).powf(2.2) * 0.5 * 255.0;
    for (led, share) in [(0, 0.3), (1, 0.3), (2, 1.0), (3, 1.0)] {
        let at = 5 + led * 3;
        for byte in &packet[at..at + 3] {
            assert!(
                (f32::from(*byte) - light * share).abs() <= 1.0,
                "{led}: {packet:?}"
            );
        }
    }
}

/// Nobody has said where its ends are, so only a colour for the whole of it counts. The limit on it stays.
#[test]
fn a_strip_without_a_layout_takes_a_whole_colour_alone() {
    let big = colour(255, 255, 255);
    let sent = |stretches: serde_json::Value| {
        let kept = Arc::<Kept>::default();
        let bridge = LedOutputBridge::from_sender(kept.clone());
        let strip = ActiveStrip {
            layout: None,
            ..desk(
                UsbOutputPlan::Serial("COM1".into()),
                300,
                StripWire::default(),
            )
        };
        SolidUsbOutput::for_strip(&bridge, &strip)
            .send(&painted(&big, stretches), &ColorCorrectionConfig::default())
            .unwrap();
        let packet = kept.0.lock().unwrap()[0].clone();
        let steps = |c: usize| -> u32 {
            let pixels = packet[5..packet.len() - 1].chunks(3);
            pixels.map(|led| u32::from(led[c])).sum()
        };
        [steps(0), steps(1), steps(2)]
    };
    let white = sent(serde_json::json!([]));
    assert!(white.iter().all(|steps| *steps == white[0]) && white[0] > 0);
    let blue = |from: u16, to: u16, share: u8| serde_json::json!([{ "from": from, "to": to, "r": 0, "g": 0, "b": 255, "share": share }]);
    assert_eq!(sent(blue(0, 5000, 100)), white);
    let whole = sent(blue(0, 10000, 100));
    assert_eq!([whole[0], whole[1]], [0, 0]);
    assert!(whole[2] as f32 * 20.0 / 255.0 <= 400.0, "{whole:?}");
    let dim = sent(blue(0, 10000, 30))[2] as f32 / whole[2] as f32;
    assert!((dim - 0.3).abs() < 0.05, "{dim}");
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
    /// The longest packet the board takes, in bytes; 0 for any.
    longest: AtomicUsize,
    last: AtomicUsize,
}

struct Port(Arc<Ports>);

impl Write for Port {
    fn write(&mut self, packet: &[u8]) -> io::Result<usize> {
        let one_less = |left: usize| left.checked_sub(1);
        let refusals = &self.0.refusals;
        if refusals
            .try_update(Ordering::SeqCst, Ordering::SeqCst, one_less)
            .is_ok()
            || (1..packet.len()).contains(&self.0.longest.load(Ordering::SeqCst))
        {
            self.0.refused.fetch_add(1, Ordering::SeqCst);
            return Err(io::Error::other("the device does not answer"));
        }
        self.0.last.store(packet.len(), Ordering::SeqCst);
        self.0.writes.fetch_add(1, Ordering::SeqCst);
        Ok(packet.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn ports() -> (Arc<Ports>, LedOutputBridge) {
    let ports = Arc::<Ports>::default();
    let opened = Arc::clone(&ports);
    let bridge = LedOutputBridge::with_serial_writer_for_tests(move |_| {
        opened.opens.fetch_add(1, Ordering::SeqCst);
        Ok(Box::new(Port(Arc::clone(&opened))))
    });
    (ports, bridge)
}

/// A colour held on a serial strip, sent once.
fn held_on_a_port() -> (Arc<Ports>, LedOutputBridge, SolidHold) {
    let (ports, bridge) = ports();
    let hold = held_over(&bridge);
    (ports, bridge, hold)
}

/// A board that keeps to its own number of LEDs refuses the frame that goes on to the old end. The port is
/// opened anew for the strip as it is, or a corrected number costs a colour.
#[test]
fn a_frame_too_long_for_the_board_is_sent_again_as_long_as_the_strip() {
    let (ports, bridge) = ports();
    let of = |led_count| {
        let strip = ActiveStrip {
            id: None,
            plan: UsbOutputPlan::Serial("COM1".into()),
            layout: None,
            led_count,
            wire: StripWire::default(),
            color_order: LedColorOrder::default(),
        };
        SolidUsbOutput::for_strip(&bridge, &strip)
    };
    let send = |leds| of(leds).send(&colour(255, 0, 0), &ColorCorrectionConfig::default());
    send(60).unwrap();
    let right = ports.last.load(Ordering::SeqCst);
    send(180).unwrap();
    ports.longest.store(right, Ordering::SeqCst);

    assert_eq!(send(60), Ok(()));
    assert_eq!(ports.last.load(Ordering::SeqCst), right);
    assert_eq!(ports.refused.load(Ordering::SeqCst), 1);
}

/// Of a WLED device with more LEDs than the layout lights, the first frames and those of the hold go to its
/// end. A drag sends one for every step, and each would be three datagrams.
#[test]
fn a_step_of_a_drag_goes_no_further_than_one_datagram() {
    let (socket, config) = receiver();
    let config = WledSinkConfig {
        led_count: 1000,
        protocol: WledProtocol::Ddp,
        ..config
    };
    let strip = ActiveStrip {
        id: None,
        plan: UsbOutputPlan::Wled(config),
        layout: Some(serde_json::from_value(super::calibration_for_tests()).unwrap()),
        led_count: 60,
        wire: StripWire::default(),
        color_order: LedColorOrder::default(),
    };
    let bridge = LedOutputBridge::from_sender(Arc::new(NoPort));
    let output = SolidUsbOutput::for_strip(&bridge, &strip);
    let linear = ColorCorrectionConfig {
        gamma_r: 1.0,
        gamma_g: 1.0,
        gamma_b: 1.0,
        ..ColorCorrectionConfig::default()
    };
    let first = colour(200, 0, 0);
    // Where the datagram begins, in bytes, and its first LED.
    let begins = |sent: &[u8]| {
        let offset = u32::from_be_bytes([sent[4], sent[5], sent[6], sent[7]]);
        (offset, [sent[10], sent[11], sent[12]])
    };
    output.send(&first, &linear).unwrap();
    let start: Vec<_> = (0..3).map(|_| begins(&next(&socket))).collect();
    assert_eq!(start.last(), Some(&(0, [200, 0, 0])));

    let hold = SolidHold::start_at(&output, linear.clone(), &first, FAR_OFF).unwrap();
    let output = output.with_hold(Some(hold.handle()));
    for red in [180, 90, 0, 40] {
        output.send(&colour(red, 0, 0), &linear).unwrap();
        assert_eq!(begins(&next(&socket)), (0, [red, 0, 0]));
    }
}

fn held_over(bridge: &LedOutputBridge) -> SolidHold {
    let strip = ActiveStrip {
        id: None,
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
