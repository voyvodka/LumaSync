//! How long each step of the worker takes. The production loop runs, on a clock that jumps from one
//! wake to the next, so nothing is waited for; what lies between two of its waits is measured on the
//! machine's.

use std::hint::black_box;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use super::clips::{native_frame, Clip};
use super::report::{Report, Unit};
use crate::commands::ambilight_capture::{
    create_live_frame_source, detect_black_borders, reduce_native_frame, AmbilightFrameSource,
    CapturedFrame, LatestFrame, Seen, SessionWriter, BLACK_BORDER_THRESHOLD,
};
use crate::commands::hue::frame::{HueAreaChannel, HueColorSender, HueFrameRx, HueScreenRegion};
use crate::commands::hue::state_store::{HueActiveOutputContext, HueOutputLive};
use crate::commands::led_calibration::{LedCalibrationConfig, LedSegmentCounts};
use crate::commands::led_output::{
    FirmwareProfile, LedChipType, LedOutputBridge, LedOutputError, LedPacketSender, StripWire,
};
use crate::commands::lighting_mode::borrowed::{build_preview_emit_context, LampGate};
use crate::commands::lighting_mode::config::DEFAULT_EFFECT;
use crate::commands::lighting_mode::effect_source::create_effect_frame_source;
use crate::commands::lighting_mode::effects::{EffectClockSlot, EffectDraw};
use crate::commands::lighting_mode::live::{AmbilightLiveSettings, RoomGeometryLive};
use crate::commands::lighting_mode::strip_set::StripSpec;
use crate::commands::lighting_mode::test_support::{worker_test_guard, PushSource, Watchdog};
use crate::commands::lighting_mode::usb_output::UsbOutputPlan;
use crate::commands::lighting_mode::worker::{start_ambilight_worker, WorkerPacing, WorkerTime};
use crate::commands::lighting_mode::{AMBILIGHT_CAPTURE_ATTEMPTS, AMBILIGHT_FRAME_ATTEMPTS};
use crate::commands::room_feed::{Cut, RoomFeed};
use crate::commands::runtime_telemetry::SharedRuntimeTelemetry;

/// Frames of a round that are not counted: caches, buffers and the scene stage settle.
const WARM: usize = 8;
const FRAMES: usize = 60;
/// Repeats of the last colours after them.
const REPEATS: usize = 60;
const CLIP_FRAMES: usize = 48;

/// What a read of the clock moves it by, so time passes while the loop works.
const READ_NS: u64 = 2_000;

const STRIPS: [u16; 2] = [164, 300];

/// Sizes a capture is asked to make small.
const SCREENS: [(usize, usize); 5] = [
    (1920, 1080),
    (2560, 1440),
    (3440, 1440),
    (5120, 1440),
    (3840, 2160),
];

pub(super) fn measure(report: &mut Report, rounds: usize) {
    let _watchdog = Watchdog::arm("bench_steps", Duration::from_secs(1200));
    let _guard = worker_test_guard();
    let screens = SCREENS.map(|(width, height)| (width, height, native_frame(width, height)));
    let clips = Clip::ALL.map(|clip| (clip, clip.frames(CLIP_FRAMES)));
    for _ in 0..rounds {
        for (width, height, native) in &screens {
            let reduced = timed(FRAMES, |_| {
                reduce_native_frame(native, *width as u32, *height as u32)
            });
            report.add(&format!("shrink {width}x{height}"), Unit::Micros, reduced);
        }
        for (clip, frames) in &clips {
            if *clip == Clip::Film {
                let found = timed(FRAMES, |at| {
                    detect_black_borders(&frames[at % frames.len()], BLACK_BORDER_THRESHOLD)
                });
                report.add("find black bars", Unit::Micros, found);
            }
            for leds in STRIPS {
                let steps = run(leds, Some(frames), false);
                let name = format!("frame step, {leds} LEDs + Hue, {}", clip.name());
                report.add(&name, Unit::Micros, steps.frame);
                let name = format!("output step between frames, {leds} LEDs");
                report.add(&name, Unit::Micros, steps.output);
                report.add("Hue step between frames", Unit::Micros, steps.hue);
                if *clip == Clip::Film {
                    let seen = run(leds, Some(frames), true);
                    let name = format!("frame step beside the 3D room, {leds} LEDs + Hue");
                    report.add(&name, Unit::Micros, seen.frame);
                    let name = format!("frame step that feeds the 3D room, {leds} LEDs + Hue");
                    report.add(&name, Unit::Micros, seen.room);
                }
            }
        }
        for leds in STRIPS {
            let name = format!("effect step, {leds} LEDs + Hue");
            report.add(&name, Unit::Micros, run(leds, None, false).frame);
        }
        grab(report);
    }
}

fn timed<T>(count: usize, mut work: impl FnMut(usize) -> T) -> Vec<f64> {
    (0..count)
        .map(|at| {
            let started = Instant::now();
            black_box(work(at));
            micros(started.elapsed())
        })
        .collect()
}

fn micros(time: Duration) -> f64 {
    time.as_secs_f64() * 1e6
}

/// The whole screen as X11 hands it over. The other systems bring frames by themselves, and `live`
/// has them.
fn grab(report: &mut Report) {
    if !cfg!(target_os = "linux") {
        return;
    }
    let opened = create_live_frame_source();
    let grabbed = opened.and_then(|mut source| {
        let mut taken = Vec::new();
        for _ in 0..FRAMES / 4 {
            let started = Instant::now();
            black_box(source.capture_frame()?);
            taken.push(micros(started.elapsed()));
        }
        Ok(taken)
    });
    match grabbed {
        Ok(taken) => report.add("grab the X11 screen", Unit::Micros, taken),
        Err(error) => println!("  no X11 screen to grab: {}", error.as_reason()),
    }
}

/// Microseconds of the steps of one run, by what they did.
#[derive(Debug, Default, PartialEq)]
struct Steps {
    /// Brought a new frame, and sent it.
    frame: Vec<f64>,
    /// Sent the strip again with no new frame.
    output: Vec<f64>,
    /// Gave Hue a target and the strip nothing.
    hue: Vec<f64>,
    /// Brought a new frame, sent it, and gave the 3D room the colours.
    room: Vec<f64>,
}

#[derive(Default)]
struct Script {
    /// Frames that came so far.
    index: usize,
    /// When the wait before this step ended.
    began: Option<Instant>,
    captures: usize,
    sends: usize,
    steps: Steps,
    finished: Option<Sender<()>>,
}

struct StepTime {
    started: Instant,
    now_ns: AtomicU64,
    /// The frames that come, one with every deadline: the output that is due then is sent in the
    /// step that analyses it. None for an effect, which draws its own.
    screen: Option<(SessionWriter, Vec<Arc<CapturedFrame>>)>,
    hue_targets: HueFrameRx,
    /// The 3D room got a frame since the last step.
    fed: Arc<AtomicBool>,
    script: Mutex<Script>,
}

impl StepTime {
    fn lock(&self) -> MutexGuard<'_, Script> {
        self.script.lock().unwrap_or_else(|err| err.into_inner())
    }

    fn elapsed(&self) -> Duration {
        Duration::from_nanos(self.now_ns.load(Ordering::Relaxed))
    }

    /// The step that ended with this wait.
    fn book(&self, script: &mut Script, took: Option<Duration>) {
        let captures = AMBILIGHT_CAPTURE_ATTEMPTS.load(Ordering::SeqCst);
        let sends = AMBILIGHT_FRAME_ATTEMPTS.load(Ordering::SeqCst);
        let captured = captures != std::mem::replace(&mut script.captures, captures);
        let sent = sends != std::mem::replace(&mut script.sends, sends);
        let for_hue = self.hue_targets.try_recv().is_ok();
        let for_room = self.fed.swap(false, Ordering::SeqCst);
        let Some(took) = took.map(micros).filter(|_| script.index > WARM) else {
            return;
        };
        match (captured, sent, for_hue) {
            (true, true, _) if for_room => script.steps.room.push(took),
            (true, true, _) => script.steps.frame.push(took),
            (false, true, _) => script.steps.output.push(took),
            (false, false, true) => script.steps.hue.push(took),
            _ => {}
        }
    }

    fn done(&self, steps: &Steps) -> bool {
        steps.frame.len() >= FRAMES && (self.screen.is_none() || steps.output.len() >= REPEATS)
    }
}

impl WorkerTime for StepTime {
    fn now(&self) -> Instant {
        let now = self.now_ns.fetch_add(READ_NS, Ordering::Relaxed);
        self.started + Duration::from_nanos(now)
    }

    fn wait_until(&self, until: Instant, frames: Option<(&LatestFrame, Seen)>) -> bool {
        let ended = Instant::now();
        let mut script = self.lock();
        let took = script.began.take().map(|began| ended - began);
        self.book(&mut script, took);
        if self.done(&script.steps) {
            if let Some(finished) = script.finished.take() {
                let _ = finished.send(());
            }
            drop(script);
            // Until it is stopped the loop only turns.
            std::thread::yield_now();
            return false;
        }
        let wake = until.saturating_duration_since(self.started);
        if script.steps.frame.len() < FRAMES {
            if let Some((writer, clip)) = &self.screen {
                writer.publish(Arc::clone(&clip[script.index % clip.len()]));
            }
            script.index += 1;
        }
        let now = self.elapsed().max(wake);
        self.now_ns.store(now.as_nanos() as u64, Ordering::Relaxed);
        let news = frames.is_some_and(|(slot, seen)| slot.wait_beyond(seen, Duration::ZERO));
        script.began = Some(Instant::now());
        news
    }
}

struct Discards;

impl LedPacketSender for Discards {
    fn send(&self, _port_name: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        black_box(packet);
        Ok(())
    }

    fn disconnect_session(&self, _port_name: &str) {}
}

pub(super) fn layout(leds: u16) -> LedCalibrationConfig {
    let side = leds / 5;
    LedCalibrationConfig {
        template_id: None,
        counts: LedSegmentCounts {
            top: leds / 2 - side,
            right: side,
            bottom: leds / 2 - side,
            left: side,
        },
        bottom_missing: 0,
        corner_ownership: "horizontal".to_string(),
        visual_preset: "vivid".to_string(),
        start_anchor: "top-start".to_string(),
        direction: "cw".to_string(),
        total_leds: leds,
        start_local_index: None,
    }
}

pub(super) fn lamps() -> Vec<HueAreaChannel> {
    [(0, -0.8, 0.9), (1, 0.7, -0.6)]
        .map(|(channel_id, position_x, position_y)| HueAreaChannel {
            channel_id,
            light_key: None,
            bridge_position: None,
            light_ids: vec![format!("light-{channel_id}")],
            screen_region: HueScreenRegion::Center,
            position_x,
            position_y,
            position_z: None,
            fixture: None,
        })
        .to_vec()
}

fn run(leds: u16, clip: Option<&[Arc<CapturedFrame>]>, room_seen: bool) -> Steps {
    let wire = StripWire::of(FirmwareProfile::Adalight, LedChipType::Ws2812bGrb);
    let slot = LatestFrame::new();
    let writer = slot.begin_session();
    let first = clip.map(|clip| Arc::clone(&clip[clip.len() - 1]));
    let source: Box<dyn AmbilightFrameSource> = match &first {
        Some(first) => {
            writer.publish(Arc::clone(first));
            Box::new(PushSource {
                slot: Arc::clone(&slot),
                reads: Arc::default(),
                ticks: Arc::default(),
            })
        }
        None => create_effect_frame_source(),
    };
    let (color_sender, hue_targets) = HueColorSender::with_mailbox(2);
    let (finished, ended) = channel();
    // Shorter than any wait, or a frame would be kept for its turn.
    let gap = Duration::from_millis(1);
    let fed = Arc::new(AtomicBool::new(false));
    let plan = UsbOutputPlan::Serial("COM-BENCH".to_string());
    let hue = HueOutputLive::holding(HueActiveOutputContext {
        channels: lamps(),
        color_sender,
    });
    let looks_on = room_seen.then(|| {
        let tell = Arc::clone(&fed);
        let cut = Cut {
            strips: vec![(plan.clone(), leds.into())],
            hue: Some(hue.generation()),
        };
        let room = RoomFeed::looked_at(cut, false, move |frame| {
            black_box(frame);
            tell.store(true, Ordering::SeqCst);
        });
        build_preview_emit_context(Some(Arc::<LampGate>::default())).map(|ctx| ctx.with_room(room))
    });
    let time = Arc::new(StepTime {
        started: Instant::now(),
        now_ns: AtomicU64::new(0),
        screen: clip.map(|clip| (writer, clip.to_vec())),
        hue_targets,
        fed,
        script: Mutex::new(Script {
            captures: AMBILIGHT_CAPTURE_ATTEMPTS.load(Ordering::SeqCst),
            sends: AMBILIGHT_FRAME_ATTEMPTS.load(Ordering::SeqCst),
            finished: Some(finished),
            ..Script::default()
        }),
    });
    let clock = Arc::clone(&time);
    let pacing = match clip {
        Some(_) => WorkerPacing::live(gap),
        None => WorkerPacing::drawn(
            gap,
            EffectDraw {
                live: Arc::new(Mutex::new(DEFAULT_EFFECT)),
                clock: EffectClockSlot::default(),
            },
        ),
    };
    let worker = start_ambilight_worker(
        LedOutputBridge::from_sender(Arc::new(Discards)),
        vec![StripSpec {
            plan: Some(plan),
            layout: Some(layout(leds)),
            wire,
            correction: Default::default(),
            color_order: None,
        }],
        AmbilightLiveSettings::new(0.9, true, 0.35, 1.0),
        source,
        SharedRuntimeTelemetry::default(),
        Some(hue),
        None,
        looks_on.flatten(),
        RoomGeometryLive::new(None),
        WorkerPacing {
            clock: Arc::new(move || clock.now()),
            time: time.clone(),
            ..pacing
        },
    )
    .expect("worker starts");
    ended.recv().expect("the run ends");
    worker.stop();
    let steps = std::mem::take(&mut time.lock().steps);
    steps
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every step is found, and told from the others.
    #[test]
    fn a_run_brings_as_many_steps_of_each_kind_as_it_promises() {
        let _watchdog = Watchdog::arm("bench steps", Duration::from_secs(300));
        let _guard = worker_test_guard();
        let still = Arc::new(CapturedFrame::new(32, 18, vec![[90, 20, 200]; 32 * 18]));
        let moved = Arc::new(CapturedFrame::new(32, 18, vec![[20, 200, 90]; 32 * 18]));

        let steps = run(60, Some(&[Arc::clone(&still), Arc::clone(&moved)]), false);
        assert_eq!(steps.frame.len(), FRAMES);
        assert!(steps.output.len() >= REPEATS && !steps.hue.is_empty());

        assert!(steps.room.is_empty());
        assert!(!run(60, Some(&[still, moved]), true).room.is_empty());

        assert!(run(60, None, false).frame.len() >= FRAMES);
    }
}
