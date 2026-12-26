//! The HTTP-fallback request budget: no sliding one-second window may hold
//! more than the pacer's ceiling, whatever the light count or the bridge's
//! throttle behaviour.

use std::sync::atomic::Ordering as AtomicOrdering;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use super::super::bridge_identity::tests::self_signed;
use super::super::frame::{
    linear_rgb_to_xy, HueAreaChannel, HueColorSender, HueMotion, HueRgb, HueScreenRegion,
};
use super::super::test_bridge::{Reply, TestBridge};
use super::super::transport::blocking_client_for_key;
use super::http_fallback::{
    flatten_light_slots, run_http_fallback_loop, spawn_hue_http_sender, BridgeLightSink,
    LightPutOutcome, LightPutSink, LightState, RequestPacer, HUE_HTTP_FALLBACK_MAX_INTERVAL_MS,
};
use crate::commands::led_output::EncoderPlan;
use crate::test_wait::wait_until;

fn put_one_light(bridge: &TestBridge) -> LightPutOutcome {
    put_light(bridge, "light-1")
}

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

/// reqwest's own `Display` stops at "error sending request", which reads as
/// an offline bridge.
#[test]
fn a_put_refused_over_the_certificate_says_so() {
    let impostor = TestBridge::presenting(&self_signed("not-a-bridge"), &[], |_, _, _| Reply::ok());

    let LightPutOutcome::Failed(reason) = put_one_light(&impostor) else {
        panic!("a refused certificate is a failed PUT");
    };

    assert!(reason.contains("HUE_BRIDGE_IDENTITY_MISMATCH"), "{reason}");
    assert!(impostor.requests().is_empty());
}

/// The network dropped for a moment: the bridge never saw the request.
#[test]
fn a_put_nobody_answered_is_not_a_refusal() {
    let bridge = TestBridge::start(|_, _, _| Reply::ok());
    let gone = bridge.authority.clone();
    drop(bridge);
    let sink = BridgeLightSink {
        client: blocking_client_for_key("app-key").unwrap(),
        bridge_ip: gone,
        username: "app-key".to_string(),
    };

    let outcome = sink.put_light("light-1", 0.3, 0.3, 50.0);

    assert!(
        matches!(outcome, LightPutOutcome::Unanswered(_)),
        "{outcome:?}"
    );
}

#[test]
fn a_bridge_put_is_ok_throttled_or_failed_by_its_status() {
    let answering = |status| {
        put_one_light(&TestBridge::start(move |_, _, _| {
            Reply::json(status, serde_json::json!({}))
        }))
    };

    assert_eq!(answering(200), LightPutOutcome::Ok);
    assert_eq!(answering(429), LightPutOutcome::Throttled(None));
    assert_eq!(answering(503), LightPutOutcome::Throttled(None));
    assert_eq!(
        answering(404),
        LightPutOutcome::Failed("rejected: HUE_NOT_FOUND".to_string())
    );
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

/// `color.xy` holds no level, so black went out as the white point at full brightness and a dark
/// scene lit the room.
#[test]
fn a_dark_colour_is_dim_and_black_is_off() {
    let bridge = TestBridge::start(|_, _, _| Reply::ok());
    let (tx, _shutdown) = spawn_hue_http_sender(
        blocking_client_for_key("app-key").unwrap(),
        bridge.authority.clone(),
        "app-key".to_string(),
        vec![channel_with_lights(0, &["light-1"])],
    );
    let put = |color: HueRgb, brightness: f32| {
        let before = bridge.requests().len();
        tx.try_send_channels(vec![color], brightness, HueMotion::Snap);
        wait_until("a PUT arrives", || bridge.requests().len() > before);
        bridge.requests().last().unwrap().json()
    };
    let off = serde_json::json!({ "on": { "on": false } });
    let dimming = |body: &serde_json::Value| {
        assert_eq!(body["on"]["on"], true, "{body}");
        body["dimming"]["brightness"].as_f64().unwrap()
    };

    assert!((dimming(&put([0.2; 3], 1.0)) - 20.0).abs() < 1e-6);
    assert_eq!(put([0.0; 3], 1.0), off);
    assert!((dimming(&put([1.0; 3], 1.0)) - 100.0).abs() < 1e-6);
    // A pure blue is a lamp's whole blue, whatever its luminance.
    assert!((dimming(&put([0.0, 0.0, 1.0], 1.0)) - 100.0).abs() < 1e-6);
    assert_eq!(put([1.0; 3], 0.0), off);
}

/// Each lamp gets about one request a second, so an off lamp must not be told off again because the
/// slider moved or the picture kept a colour under it.
#[test]
fn off_is_one_state_whatever_the_colour_and_the_slider_say() {
    let off = LightState::new([0.0; 3], 1.0);

    assert_eq!(LightState::new([0.0; 3], 0.4), off);
    assert_eq!(LightState::new([0.9, 0.1, 0.3], 0.0), off);
    assert_ne!(LightState::new([0.01; 3], 1.0), off);
}

/// Here a gradient lamp has one colour, the mean of its zones. What a lamp has of the brightness is no part of its
/// colour: 2 % of an orange, rounded to 255 steps, would have come out red.
#[test]
fn a_painted_lamp_has_the_mean_of_its_zones_and_keeps_its_hue_however_dim() {
    let bridge = TestBridge::start(|_, _, _| Reply::ok());
    let (tx, _shutdown) = spawn_hue_http_sender(
        blocking_client_for_key("app-key").unwrap(),
        bridge.authority.clone(),
        "app-key".to_string(),
        vec![
            channel_with_lights(0, &["strip"]),
            channel_with_lights(1, &["bulb"]),
            channel_with_lights(2, &["strip"]),
            channel_with_lights(3, &["dark"]),
        ],
    );
    let orange = [1.0f32, 0.2, 0.01];
    tx.try_send_painted(
        vec![
            [1.0, 0.0, 0.0],
            orange.map(|v| v * 0.02),
            [0.0, 0.0, 0.5],
            [0.0; 3],
        ],
        vec![1.0, 0.02, 0.5, 0.0],
        0.8,
    );
    wait_until("each lamp has its colour", || bridge.requests().len() == 3);
    let sent = |id: &str| {
        let requests = bridge.requests();
        let own = requests.iter().find(|one| one.path.ends_with(id));
        own.expect("a PUT").json()
    };
    let near = |body: &serde_json::Value, light: HueRgb, dimming: f64| {
        let (x, y, _) = linear_rgb_to_xy(light[0].into(), light[1].into(), light[2].into());
        let own = &body["color"]["xy"];
        assert!((own["x"].as_f64().unwrap() - x).abs() < 0.003, "{body}");
        assert!((own["y"].as_f64().unwrap() - y).abs() < 0.003, "{body}");
        let own = body["dimming"]["brightness"].as_f64().unwrap();
        assert!((own - dimming).abs() < 0.3, "{body}");
    };
    near(&sent("bulb"), orange, 0.02 * 80.0);
    near(&sent("strip"), [0.5, 0.0, 0.25], 0.5 * 80.0);
    assert_eq!(sent("dark"), serde_json::json!({ "on": { "on": false } }));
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

    fn light_ids(&self) -> Vec<String> {
        self.sent_at
            .lock()
            .unwrap()
            .iter()
            .map(|(_, id)| id.clone())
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

/// Round-robin, not lowest-index-first: with a permanent firehose every
/// light is always dirty, and a naive scan would starve every light but
/// the first out of the budget.
#[test]
fn http_fallback_spreads_the_budget_across_every_light() {
    let channels = vec![channel_with_lights(0, &["a", "b", "c", "d"])];
    let sink = RecordingSink::default();
    run_loop_under_load(&channels, 40, &sink, |s| {
        let ids = s.light_ids();
        ["a", "b", "c", "d"]
            .iter()
            .all(|want| ids.iter().any(|id| id == want))
    });

    let ids = sink.light_ids();
    for expected in ["a", "b", "c", "d"] {
        assert!(
            ids.iter().any(|id| id == expected),
            "light {expected} never got a slot: {ids:?}"
        );
    }
}

/// A light listed by two channels must not consume two slots per round.
#[test]
fn flatten_light_slots_dedupes_lights_shared_between_channels() {
    let channels = vec![
        channel_with_lights(0, &["a", "b"]),
        channel_with_lights(1, &["b", "c"]),
    ];
    let slots = flatten_light_slots(&channels);
    assert_eq!(
        slots
            .iter()
            .map(|s| s.light_id.as_str())
            .collect::<Vec<_>>(),
        vec!["a", "b", "c"]
    );
    // First channel wins the shared light.
    assert_eq!(slots[1].channel_index, 0);
}

#[test]
fn http_fallback_loop_exits_when_the_color_channel_disconnects() {
    let channels = vec![channel_with_lights(0, &["a"])];
    let slots = flatten_light_slots(&channels);
    let (tx, rx) = HueColorSender::with_mailbox(1);
    drop(tx);

    let sink = RecordingSink::default();
    let mut pacer = RequestPacer::new(10);
    // Would hang forever if disconnect were not an exit condition.
    run_http_fallback_loop(&sink, &slots, &rx, &mut pacer);
    assert!(sink.timestamps().is_empty());
}

/// An area with no addressable lights must still drain the channel, or
/// `stop_hue_stream` would burn its full timeout waiting for shutdown.
#[test]
fn http_fallback_loop_with_no_lights_still_observes_disconnect() {
    let (tx, rx) = HueColorSender::with_mailbox(1);
    drop(tx);
    let sink = RecordingSink::default();
    let mut pacer = RequestPacer::new(10);
    run_http_fallback_loop(&sink, &[], &rx, &mut pacer);
}

/// A request that overruns its slot leaves `next_slot` in the past. Without
/// the `max(now, next_slot)` anchor the loop would fire a catch-up burst and
/// blow the window — the exact failure the per-iteration pace had.
#[test]
fn pacer_does_not_burst_to_catch_up_after_an_overrunning_request() {
    let channels = vec![channel_with_lights(0, &["a", "b", "c"])];
    let overrun = Duration::from_millis(300);
    let sink = RecordingSink {
        first_takes: overrun,
        ..RecordingSink::default()
    };
    let budget = 20;
    run_loop_under_load(&channels, budget, &sink, |s| s.timestamps().len() >= 5);

    let timestamps = sink.timestamps();
    assert!(timestamps.len() >= 5, "got {} requests", timestamps.len());
    let over = timestamps[0] + overrun;
    for (slot, at) in timestamps[1..].iter().enumerate() {
        let due = over + Duration::from_secs(1) / budget * slot as u32;
        assert!(
            *at >= due,
            "catch-up burst detected: request {slot} after the overrun came {:?} early",
            due - *at
        );
    }
}

/// On a clock of its own, where a request that overran its slot by most of a second is followed by
/// others at once: the budget holds over every second, that one's included.
#[test]
fn no_second_holds_more_than_the_budget_after_an_overrun() {
    let mut pacer = RequestPacer::new(10);
    let mut now = Instant::now();
    let mut sent = Vec::new();
    for n in 0..40 {
        now += pacer.time_until_slot(now);
        if n == 5 {
            now += Duration::from_millis(900);
        }
        pacer.consume(now);
        sent.push(now);
    }
    for start in &sent {
        let second = *start..*start + Duration::from_secs(1);
        let held = sent.iter().filter(|at| second.contains(*at)).count();
        assert!(held <= 10, "{held} requests in one second");
    }
}

/// Answers its first PUTs from `script`, then `Ok`.
struct ScriptedSink {
    script: Mutex<std::collections::VecDeque<LightPutOutcome>>,
    put: Mutex<Vec<String>>,
}

impl LightPutSink for ScriptedSink {
    fn put_light(&self, light_id: &str, _x: f64, _y: f64, _dimming: f64) -> LightPutOutcome {
        self.put.lock().unwrap().push(light_id.to_string());
        let next = self.script.lock().unwrap().pop_front();
        next.unwrap_or(LightPutOutcome::Ok)
    }
}

/// Solid sends its colour once, and nothing repeats it.
fn one_colour_over(script: Vec<LightPutOutcome>, puts: usize) -> Vec<String> {
    let slots = flatten_light_slots(&[channel_with_lights(0, &["a"])]);
    let sink = ScriptedSink {
        script: Mutex::new(script.into()),
        put: Mutex::default(),
    };
    let (tx, rx) = HueColorSender::with_mailbox(1);
    tx.try_send(200, 10, 40, 1.0);
    thread::scope(|scope| {
        let sink = &sink;
        scope.spawn(move || {
            for _ in 0..MOST_FEEDS {
                if sink.put.lock().unwrap().len() >= puts {
                    break;
                }
                thread::sleep(Duration::from_millis(2));
            }
            drop(tx);
        });
        run_http_fallback_loop(sink, &slots, &rx, &mut RequestPacer::new(100));
    });
    sink.put.into_inner().unwrap()
}

/// The lamp used to keep its old colour under a card that said Streaming.
#[test]
fn a_colour_lost_to_a_network_drop_is_sent_again() {
    let lost = || LightPutOutcome::Unanswered("no route".to_string());
    assert_eq!(one_colour_over(vec![lost(), lost()], 3), ["a", "a", "a"]);
}

/// Widened while nobody answers, and back at its own pace with the first answer: the wait was for
/// the network, not for a bridge that asked for room.
#[test]
fn pacer_returns_to_its_pace_once_the_bridge_answers_again() {
    let mut pacer = RequestPacer::new(10);
    let floor = pacer.floor;

    for _ in 0..10 {
        pacer.on_unanswered();
    }
    assert_eq!(
        pacer.interval,
        Duration::from_millis(HUE_HTTP_FALLBACK_MAX_INTERVAL_MS)
    );
    pacer.on_success();
    assert_eq!(pacer.interval, floor);
}

/// The network came back to a bridge that asks for a pause. Its next answer went back to the pace from
/// before the silence, over the one just asked for.
#[test]
fn a_throttle_after_a_silence_is_kept() {
    let mut pacer = RequestPacer::new(10);
    pacer.on_unanswered();
    pacer.on_throttle(Some(2_000));
    assert_eq!(pacer.interval, Duration::from_millis(2_000));

    pacer.on_success();
    assert_eq!(pacer.interval, Duration::from_millis(1_800));
}

#[test]
fn pacer_widens_on_throttle_and_decays_back_toward_the_floor() {
    let mut pacer = RequestPacer::new(10);
    let floor = pacer.floor;
    assert_eq!(pacer.interval, floor);

    pacer.on_throttle(None);
    assert_eq!(pacer.interval, floor * 2);
    pacer.on_throttle(None);
    assert_eq!(pacer.interval, floor * 4);

    // A bridge-supplied Retry-After wins when it asks for longer.
    pacer.on_throttle(Some(3_000));
    assert_eq!(pacer.interval, Duration::from_millis(3_000));

    // Never past the ceiling, never below the floor.
    for _ in 0..10 {
        pacer.on_throttle(Some(u64::MAX / 2));
    }
    assert_eq!(
        pacer.interval,
        Duration::from_millis(HUE_HTTP_FALLBACK_MAX_INTERVAL_MS)
    );
    for _ in 0..500 {
        pacer.on_success();
    }
    assert_eq!(pacer.interval, floor);
}

/// A 429 must actually slow the loop down. Before the fix every fault was
/// discarded with `let _ =`, so a throttling bridge had no way to reach us.
///
/// Anchored on the pacer's own `floor` rather than a measured `first_gap`:
/// a wall-clock baseline inflates under a loaded runner just like every
/// other gap, but the inflation is proportionally worst on the smallest
/// measurement, so multiplying it out as a threshold chases a moving
/// target (observed CI failure: missed a `* 4` threshold by 1.7ms).
#[test]
fn http_fallback_slows_down_when_the_bridge_throttles() {
    let channels = vec![channel_with_lights(0, &["a", "b"])];
    let throttle_count: u32 = 4;
    let sink = RecordingSink {
        throttle_first_n: std::sync::atomic::AtomicUsize::new(throttle_count as usize),
        ..RecordingSink::default()
    };
    let budget = 100;
    // The widest gap is between requests 5 and 6, so six is the smallest run
    // that can carry the assertion.
    let started = run_loop_under_load(&channels, budget, &sink, |s| s.timestamps().len() >= 6);

    let timestamps = sink.timestamps();
    assert!(timestamps.len() >= 6, "got {} requests", timestamps.len());

    let floor = RequestPacer::new(budget).floor;
    let sixth = timestamps[5].duration_since(started);
    // 4 throttles double the interval 4 times, so its last wait alone is
    // floor * 2^4. Five waits at the floor are a third of that. Read from
    // before the first request, which no delay can shorten.
    let widened = floor * (1u32 << throttle_count);
    assert!(
        sixth >= widened,
        "interval did not widen under throttling: request 6 came after {sixth:?}, and the \
         last wait before it is {widened:?} (floor {floor:?} * 2^{throttle_count})"
    );
}
