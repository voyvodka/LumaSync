//! The HTTP-fallback request budget: no sliding one-second window may hold
//! more than the pacer's ceiling, whatever the light count or the bridge's
//! throttle behaviour.

use std::sync::atomic::Ordering as AtomicOrdering;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use super::super::frame::{HueAreaChannel, HueColorSender, HueMotion, HueScreenRegion};
use super::super::test_bridge::{Reply, TestBridge};
use super::super::transport::blocking_client_for_key;
use super::http_fallback::{
    flatten_light_slots, run_http_fallback_loop, BridgeLightSink, LightPutOutcome, LightPutSink,
    LightState, RequestPacer,
};
use crate::commands::led_output::EncoderPlan;
fn put_light(bridge: &TestBridge, light_id: &str) -> LightPutOutcome {
    BridgeLightSink {
        client: blocking_client_for_key("app-key").unwrap(),
        bridge_ip: bridge.authority.clone(),
        username: "app-key".to_string(),
    }
    .put_light(light_id, 0.3, 0.3, 50.0)
}

#[test]
fn a_light_id_that_is_not_a_resource_id_is_never_written_to() {
    let bridge = TestBridge::start(|_, _, _| Reply::ok());

    let outcome = put_light(&bridge, "../device/dev-1");

    assert!(matches!(outcome, LightPutOutcome::Failed(_)), "{outcome:?}");
    assert!(bridge.requests().is_empty());
}

/// The fallback's `color.xy` is the chromaticity of the linear colour it was
/// handed. Reference: skin tone (224, 172, 105) → `(v/255)^2.2` =
/// (0.7519, 0.4205, 0.1420) → Hue's wide-gamut matrix → (0.4666, 0.3981);
/// the fallback's `u8` rounding moves that by under 0.002. Before the fix a
/// second EOTF made it (0.5750, 0.3816), a saturated orange, and mid-grey kept
/// its white point only because equal channels stay equal.
#[test]
fn http_fallback_xy_is_the_chromaticity_of_the_linear_colour() {
    let plan = EncoderPlan::default();
    for (srgb, (ex, ey)) in [
        ([224u8, 172, 105], (0.4666, 0.3981)),
        ([255, 128, 0], (0.6100, 0.3761)),
        ([128, 128, 128], (0.3227, 0.3290)),
    ] {
        let linear = plan.correct_precise(srgb.map(f32::from));
        let (x, y, dimming) = LightState::new(linear, 0.5).to_put_args();
        assert!(
            (x - ex).abs() < 2e-3 && (y - ey).abs() < 2e-3,
            "{srgb:?}: xy ({x:.4}, {y:.4}), expected ({ex}, {ey})"
        );
        let level = f64::from(linear.into_iter().fold(0.0, f32::max)) * 100.0;
        assert!(
            (dimming - level * 0.502).abs() < 0.2,
            "{srgb:?}: dimming {dimming}, the colour's own level is {level}"
        );
    }
}

// -----------------------------------------------------------------------
// HTTP-fallback request budget
// -----------------------------------------------------------------------

/// Recording sink: timestamps every PUT so the pacing invariant can be
/// asserted without a bridge, and can be scripted to reply with throttles.
#[derive(Default)]
struct RecordingSink {
    sent_at: Mutex<Vec<(Instant, String)>>,
    throttle_first_n: std::sync::atomic::AtomicUsize,
    first_takes: Duration,
}

impl LightPutSink for RecordingSink {
    fn put_light(&self, light_id: &str, _x: f64, _y: f64, _dimming: f64) -> LightPutOutcome {
        let first = {
            let mut sent = self.sent_at.lock().unwrap();
            sent.push((Instant::now(), light_id.to_string()));
            sent.len() == 1
        };
        if first {
            thread::sleep(self.first_takes);
        }
        if self
            .throttle_first_n
            .try_update(AtomicOrdering::AcqRel, AtomicOrdering::Acquire, |n| {
                if n > 0 {
                    Some(n - 1)
                } else {
                    None
                }
            })
            .is_ok()
        {
            return LightPutOutcome::Throttled(None);
        }
        LightPutOutcome::Ok
    }
}

impl RecordingSink {
    fn timestamps(&self) -> Vec<Instant> {
        self.sent_at
            .lock()
            .unwrap()
            .iter()
            .map(|(at, _)| *at)
            .collect()
    }
}

fn channel_with_lights(channel_id: u8, light_ids: &[&str]) -> HueAreaChannel {
    HueAreaChannel {
        channel_id,
        light_key: None,
        bridge_position: None,
        light_ids: light_ids.iter().map(|id| (*id).to_string()).collect(),
        screen_region: HueScreenRegion::Center,
        position_x: 0.0,
        position_y: 0.0,
        position_z: None,
        fixture: None,
    }
}

/// No request came ahead of its slot at `budget` a second. Counted from before the first: a busy
/// machine notes a request late, and one noted late looks closer to the next than it was.
fn assert_within_budget(started: Instant, timestamps: &[Instant], budget: u32) {
    for (slot, at) in timestamps.iter().enumerate() {
        let due = Duration::from_secs(1) / budget * slot as u32;
        let came = at.duration_since(started);
        assert!(
            came >= due,
            "request {slot} came {came:?} after the start, and its slot is {due:?} after it"
        );
    }
}

/// How often a feeder that nobody stops offers a colour. It only ends a loop that sends nothing.
const MOST_FEEDS: usize = 5_000;

/// Drive the loop with a firehose of updates until `enough` says the sink
/// has seen what the caller needs, then drop the sender so the loop exits.
///
/// Feeding for a fixed wall-clock span instead turns every "at least N
/// requests got through" assertion into a race against the host's timer
/// granularity. Windows rounds both `thread::sleep` and the loop's
/// `recv_timeout` up to the ~15.6 ms system tick, so the same code that
/// lands sixteen requests locally lands three on the CI runner and the
/// lower bound fails for a reason the test was never about. So it waits for
/// the work rather than time-boxing it. Returns a moment before the first send.
fn run_loop_under_load(
    channels: &[HueAreaChannel],
    budget: u32,
    sink: &RecordingSink,
    enough: impl Fn(&RecordingSink) -> bool + Send,
) -> Instant {
    let slots = flatten_light_slots(channels);
    let channel_count = channels.len();
    let (tx, rx) = HueColorSender::with_mailbox(channel_count);
    let started = Instant::now();

    thread::scope(|scope| {
        scope.spawn(move || {
            let mut tick: u8 = 0;
            for _ in 0..MOST_FEEDS {
                if enough(sink) {
                    break;
                }
                tick = tick.wrapping_add(7);
                let level = f32::from(tick) / 255.0;
                tx.try_send_channels(vec![[level; 3]; channel_count], 1.0, HueMotion::Snap);
                thread::sleep(Duration::from_millis(5));
            }
            drop(tx);
        });

        let mut pacer = RequestPacer::new(budget);
        run_http_fallback_loop(sink, &slots, &rx, &mut pacer);
    });
    started
}

/// The pre-fix loop issued one PUT per light per iteration at 20 Hz —
/// ~200 req/s for a ten-light area against a bridge documented to take 10.
/// The budget must hold no matter how many lights the area carries.
#[test]
fn http_fallback_never_exceeds_the_request_budget_in_any_one_second_window() {
    let channels: Vec<HueAreaChannel> = (0..5)
        .map(|c| {
            let ids: Vec<String> = (0..5).map(|l| format!("light-{c}-{l}")).collect();
            channel_with_lights(c, &ids.iter().map(String::as_str).collect::<Vec<_>>())
        })
        .collect();
    assert_eq!(flatten_light_slots(&channels).len(), 25);

    let budget = 10u32;
    let sink = RecordingSink::default();
    // Twelve requests at a ten-per-second ceiling means the window the
    // budget is checked over spans more than a second either way.
    let started = run_loop_under_load(&channels, budget, &sink, |s| s.timestamps().len() >= 12);

    let timestamps = sink.timestamps();
    assert!(
        timestamps.len() >= 8,
        "expected the loop to keep sending, got {} requests",
        timestamps.len()
    );
    assert_within_budget(started, &timestamps, budget);
}
