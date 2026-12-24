//! How long a picture takes from the moment capture hands it over until an output has it. The
//! production loop on the machine's own clock, the real serial writer over a port as slow as a wire,
//! the real WLED output to a socket on this machine, the real Hue loop without its encryption. The
//! picture turns from dark to light and back, and each output notes the first packet that shows it.

use std::collections::HashMap;
use std::io::Write;
use std::net::{Ipv4Addr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use super::clips::{HEIGHT, WIDTH};
use super::report::{Report, Unit};
use super::steps::{lamps, layout};
use crate::commands::ambilight_capture::{AmbilightFrameSource, CapturedFrame, LatestFrame};
use crate::commands::hue::frame::{HueColorSender, HueFrameRx};
use crate::commands::hue::sender::{DeactivateToken, DtlsSendLoop, HUE_SENDER_MIN_INTERVAL_MS};
use crate::commands::hue::state_store::{HueActiveOutputContext, HueOutputLive};
use crate::commands::led_output::{
    wire_duration, FirmwareProfile, LedChipType, LedOutputBridge, StripWire, DEFAULT_SERIAL_BAUD,
    LED_FRAME_HEADER_BYTES,
};
use crate::commands::lighting_mode::latency::LatencyResult;
use crate::commands::lighting_mode::live::{AmbilightLiveSettings, RoomGeometryLive};
use crate::commands::lighting_mode::pacing::{capture_interval_for, SerialSendBudget, StripRate};
use crate::commands::lighting_mode::strip_set::StripSpec;
use crate::commands::lighting_mode::test_support::{worker_test_guard, PushSource, Watchdog};
use crate::commands::lighting_mode::usb_output::UsbOutputPlan;
use crate::commands::lighting_mode::worker::{start_ambilight_worker, WorkerPacing};
use crate::commands::runtime_telemetry::SharedRuntimeTelemetry;
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};

/// Twenty rounds of it are a minute an output.
const ROUND: Duration = Duration::from_secs(3);
const DDP_HEADER_BYTES: usize = 10;
const DARK: u8 = 10;
const LIGHT: u8 = 230;
/// What tells one from the other on any output. Low, because the correction's gamma takes most of a
/// half-bright white, which is what a display in HDR mode is captured as.
const LIT_BYTE: u8 = 30;

/// When the picture turned, and to what.
#[derive(Clone, Copy, Debug)]
pub(super) struct Turn {
    pub(super) at: Instant,
    pub(super) lit: bool,
}

/// A packet: when its last byte was out, and what it showed.
#[derive(Clone, Copy, Debug)]
pub(super) struct Shown {
    at: Instant,
    lit: bool,
}

pub(super) type Log = Arc<Mutex<Vec<Shown>>>;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Output {
    Wled,
    Usb(u16),
    Hue,
}

impl Output {
    pub(super) const ALL: [Self; 3] = [Self::Wled, Self::Usb(164), Self::Hue];

    pub(super) fn name(self) -> String {
        match self {
            Self::Wled => "WLED".to_string(),
            Self::Usb(leds) => format!("the last byte on USB, {leds} LEDs"),
            Self::Hue => "Hue".to_string(),
        }
    }

    /// What the worker asks its capture for with this output alone.
    pub(super) fn capture_interval(self) -> Duration {
        capture_interval_for(&match self {
            Self::Wled => vec![StripRate::Unpaced],
            Self::Usb(leds) => vec![StripRate::Wire {
                wire_ms: SerialSendBudget::for_strip(leds, wire()).wire_ms,
            }],
            Self::Hue => vec![],
        })
    }
}

fn wire() -> StripWire {
    StripWire::of(FirmwareProfile::Adalight, LedChipType::Ws2812bGrb)
}

pub(super) fn measure(report: &mut Report, rounds: usize) {
    let _watchdog = Watchdog::arm("bench_sends", ROUND * 4 * rounds as u32 * 3);
    let _guard = worker_test_guard();
    for _ in 0..rounds {
        for output in Output::ALL {
            let (slot, source) = dark_screen();
            let ran = run(output, source, |_| play(&slot, Instant::now() + ROUND));
            report_run(report, "frame", output, &ran);
        }
    }
}

pub(super) fn report_run(report: &mut Report, from: &str, output: Output, ran: &Ran) {
    let name = output.name();
    report.add(&format!("{from} to {name}"), Unit::Millis, delays(ran));
    let packets = ran.shown.len() as f64 / ran.lasted.as_secs_f64();
    report.add(&format!("packets, {name}"), Unit::PerSecond, [packets]);
}

fn dark_screen() -> (Arc<LatestFrame>, Box<dyn AmbilightFrameSource>) {
    let slot = LatestFrame::new();
    slot.publish(flat(DARK));
    let source = PushSource {
        slot: Arc::clone(&slot),
        reads: Arc::default(),
        ticks: Arc::default(),
    };
    (slot, Box::new(source))
}

fn flat(level: u8) -> CapturedFrame {
    CapturedFrame::new(
        WIDTH as u32,
        HEIGHT as u32,
        vec![[level; 3]; WIDTH * HEIGHT],
    )
}

/// Thirty frames a second with a turn every seven to thirteen of them, so none keeps falling at the
/// same point of an output's beat.
fn play(slot: &LatestFrame, until: Instant) -> Vec<Turn> {
    const GAP: Duration = Duration::from_micros(33_300);
    let mut turns = Vec::new();
    let mut lit = false;
    let mut next_turn = 7;
    let mut due = Instant::now();
    for index in 0.. {
        due += GAP;
        std::thread::sleep(due.saturating_duration_since(Instant::now()));
        if Instant::now() >= until {
            break;
        }
        if index == next_turn {
            lit = !lit;
            next_turn += 7 + index * 5 % 7;
        }
        let frame = flat(if lit { LIGHT } else { DARK });
        if turns.last().is_some_and(|turn: &Turn| turn.lit) != lit {
            turns.push(Turn {
                at: frame.captured_at,
                lit,
            });
        }
        slot.publish(frame);
    }
    turns
}

pub(super) struct Ran {
    turns: Vec<Turn>,
    shown: Vec<Shown>,
    lasted: Duration,
}

/// Milliseconds from each turn to the packet that is the first to show it. A turn the next one
/// overtook has none, nor has the last, which the end may have cut off, nor any while the output
/// shows the same all the time: a packet that already showed what the picture turned to says nothing.
pub(super) fn delays(ran: &Ran) -> Vec<f64> {
    ran.turns
        .windows(2)
        .filter_map(|turns| {
            let (turn, next) = (turns[0], turns[1]);
            let change = ran.shown.windows(2).find(|packets| {
                packets[1].at >= turn.at && packets[0].lit != turn.lit && packets[1].lit == turn.lit
            })?;
            let at = change[1].at;
            (at < next.at).then(|| (at - turn.at).as_secs_f64() * 1000.0)
        })
        .collect()
}

/// `output` alone behind the worker, over `source`, for as long as `play` runs.
pub(super) fn run(
    output: Output,
    source: Box<dyn AmbilightFrameSource>,
    play: impl FnOnce(&Log) -> Vec<Turn>,
) -> Ran {
    let shown = Log::default();
    let device = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).expect("loopback socket");
    let (plan, leds) = match output {
        Output::Wled => (
            Some(UsbOutputPlan::Wled(WledSinkConfig {
                ip: Ipv4Addr::LOCALHOST,
                port: device.local_addr().expect("address").port(),
                led_count: 164,
                protocol: WledProtocol::Ddp,
            })),
            Some(164),
        ),
        Output::Usb(leds) => (
            Some(UsbOutputPlan::Serial("COM-BENCH".to_string())),
            Some(leds),
        ),
        Output::Hue => (None, None),
    };
    let over = Arc::new(AtomicBool::new(false));
    let listener = listen(device, Arc::clone(&shown), Arc::clone(&over));
    let (hue, bridge) = if output == Output::Hue {
        let (color_sender, frames) = HueColorSender::with_mailbox(lamps().len());
        let live = HueOutputLive::holding(HueActiveOutputContext {
            channels: lamps(),
            color_sender,
        });
        (Some(live), Some(stream(frames, Arc::clone(&shown))))
    } else {
        (None, None)
    };

    let on_the_wire = Arc::clone(&shown);
    let worker = start_ambilight_worker(
        LedOutputBridge::with_paced_serial_writer_for_tests(move |_| {
            Ok(Box::new(WirePort {
                shown: Arc::clone(&on_the_wire),
                free_at: Instant::now(),
            }) as Box<dyn Write + Send>)
        }),
        vec![StripSpec {
            plan,
            layout: leds.map(layout),
            wire: wire(),
            correction: Default::default(),
            color_order: None,
        }],
        AmbilightLiveSettings::new(1.0, false, 1.0, 1.0),
        source,
        SharedRuntimeTelemetry::default(),
        hue.clone(),
        None,
        None,
        RoomGeometryLive::new(None),
        WorkerPacing {
            // As the preview's latency test runs: nothing smoothed, nothing adapted.
            latency: Some(Arc::new(|_: &LatencyResult| {})),
            ..WorkerPacing::live(output.capture_interval())
        },
    )
    .expect("worker starts");
    let started = Instant::now();
    let turns = play(&shown);
    let lasted = started.elapsed();
    worker.stop();
    over.store(true, Ordering::Relaxed);
    listener.join().expect("the device");
    if let (Some(hue), Some(bridge)) = (hue, bridge) {
        hue.publish(None);
        bridge.join().expect("the Hue loop");
    }
    let mut shown = std::mem::take(&mut *shown.lock().unwrap());
    // What was on its way before the picture ran.
    shown.retain(|shown| shown.at >= started && shown.at <= started + lasted);
    Ran {
        turns,
        shown,
        lasted,
    }
}

/// A WLED device that keeps what arrived.
fn listen(device: UdpSocket, shown: Log, over: Arc<AtomicBool>) -> JoinHandle<()> {
    device
        .set_read_timeout(Some(Duration::from_millis(50)))
        .expect("timeout");
    std::thread::spawn(move || {
        let mut datagram = [0u8; 2048];
        while !over.load(Ordering::Relaxed) {
            let Ok(length) = device.recv(&mut datagram) else {
                continue;
            };
            let at = Instant::now();
            if let Some(level) = datagram[..length].get(DDP_HEADER_BYTES) {
                shown.lock().unwrap().push(Shown {
                    at,
                    lit: *level > LIT_BYTE,
                });
            }
        }
    })
}

/// A port that takes a packet at once, as the system's buffer does, and has it out once every byte
/// before it is.
struct WirePort {
    shown: Log,
    free_at: Instant,
}

impl Write for WirePort {
    fn write(&mut self, packet: &[u8]) -> std::io::Result<usize> {
        self.free_at =
            self.free_at.max(Instant::now()) + wire_duration(packet.len(), DEFAULT_SERIAL_BAUD);
        self.shown.lock().unwrap().push(Shown {
            at: self.free_at,
            lit: packet[LED_FRAME_HEADER_BYTES] > LIT_BYTE,
        });
        Ok(packet.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// The Hue sender's own loop, writing where its DTLS session would be.
fn stream(frames: HueFrameRx, shown: Log) -> JoinHandle<()> {
    struct Bridge(Log);

    impl Write for Bridge {
        fn write(&mut self, packet: &[u8]) -> std::io::Result<usize> {
            // The last lamp's blue, of two bytes each.
            let level = packet[packet.len() - 2];
            self.0.lock().unwrap().push(Shown {
                at: Instant::now(),
                lit: level > LIT_BYTE,
            });
            Ok(packet.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    std::thread::spawn(move || {
        DtlsSendLoop {
            area_id: "bench",
            channels: &lamps(),
            light_metadata: &HashMap::new(),
            packet_counter: &AtomicU32::new(0),
            deactivate_token: &DeactivateToken::new(),
            min_interval: Duration::from_millis(HUE_SENDER_MIN_INTERVAL_MS),
            keepalive: Duration::from_secs(2),
            pulse_length: Duration::from_secs(4),
        }
        .run(&mut Bridge(shown), &frames);
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_delay_ends_at_the_first_packet_that_shows_the_turn() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let turn = |ms, lit| Turn { at: at(ms), lit };
        let packet = |ms, lit| Shown { at: at(ms), lit };
        let ran = Ran {
            turns: vec![
                turn(100, true),
                turn(400, false),
                turn(700, true),
                turn(900, false),
            ],
            shown: vec![
                packet(90, false),
                packet(105, false),
                packet(120, true),
                packet(390, true),
                packet(405, true),
                packet(450, false),
                // Nothing light comes before the next turn: that one was overtaken.
                packet(950, true),
            ],
            lasted: Duration::from_secs(1),
        };
        assert_eq!(delays(&ran), [20.0, 50.0]);

        // An output that never saw a turn: half of them are what it shows anyway.
        let blind = Ran {
            shown: (0..100).map(|index| packet(index * 10, true)).collect(),
            ..ran
        };
        assert!(delays(&blind).is_empty());
    }

    /// Whatever the machine does meanwhile, every output comes to show the picture that stays.
    #[test]
    fn every_output_is_seen_to_turn() {
        let _watchdog = Watchdog::arm("bench outputs", Duration::from_secs(300));
        let _guard = worker_test_guard();
        for output in Output::ALL {
            let (slot, source) = dark_screen();
            let ran = run(output, source, |shown| {
                let from = Instant::now();
                let until_shown = |lit| {
                    let is_out =
                        |one: &Shown| one.lit == lit && one.at >= from && one.at < Instant::now();
                    while !shown.lock().unwrap().iter().any(is_out) {
                        std::thread::yield_now();
                    }
                };
                // A worker that starts late would find the light picture first, and nothing to turn.
                until_shown(false);
                let light = flat(LIGHT);
                let at = light.captured_at;
                slot.publish(light);
                until_shown(true);
                [(at, true), (Instant::now(), false)]
                    .map(|(at, lit)| Turn { at, lit })
                    .to_vec()
            });
            assert_eq!(delays(&ran).len(), 1, "{output:?}");
        }
    }
}
