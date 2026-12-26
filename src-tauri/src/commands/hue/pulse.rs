//! The blink laid over a running stream, between the sender's easing and its
//! encoder, so whatever drives the lights keeps the frame. Reasoning in
//! docs/architecture/hue.md ("Light names and Identify").

use std::time::{Duration, Instant};

use tokio::sync::oneshot;

use super::frame::{linear_rgb_to_xy, HueRgb};

/// Pulses in one blink. With `HUE_IDENTIFY_SIGNAL_MS` that is 0.75 a second:
/// a photosensitivity limit, so never past three a second.
const PULSES: u32 = 3;
/// What is left of the picture at the bottom of a dip.
const DIP: f32 = 0.1;
/// Linear light a rise reaches: the user's brightness, held between these.
const RISE_MIN: f32 = 0.05;
const RISE_MAX: f32 = 0.25;

/// A blink asked for: the channels, by their place in the stream's list, and
/// who hears that its first packet went out.
#[derive(Debug)]
pub(crate) struct PulseRequest {
    channels: Vec<usize>,
    started: oneshot::Sender<()>,
}

impl PulseRequest {
    pub(crate) fn new(channels: Vec<usize>) -> (Self, oneshot::Receiver<()>) {
        let (started, heard) = oneshot::channel();
        (Self { channels, started }, heard)
    }
}

/// Which way one pulse goes. Fixed while the pulse weighs nothing, for every
/// channel at once: a change halfway would jump, and a gradient light's
/// segments would pull against each other.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Swing {
    Dip,
    RiseTo(f32),
}

impl Swing {
    /// Judged on luminance: a saturated blue has a large component and hardly
    /// any light to take away.
    fn over(picture: &[HueRgb], channels: &[usize], brightness: f32) -> Self {
        let rise = brightness.clamp(RISE_MIN, RISE_MAX);
        let brightest = channels
            .iter()
            .filter_map(|&channel| picture.get(channel))
            .map(|rgb| {
                let [r, g, b] = rgb.map(f64::from);
                linear_rgb_to_xy(r, g, b).2 as f32
            })
            .fold(0.0, f32::max);
        if brightest >= rise / 3.0 {
            Self::Dip
        } else {
            Self::RiseTo(rise)
        }
    }

    fn apply(self, picture: HueRgb, weight: f32) -> HueRgb {
        match self {
            Self::Dip => picture.map(|v| v * (1.0 - (1.0 - DIP) * weight)),
            Self::RiseTo(white) => picture.map(|v| v + (white - v) * weight),
        }
    }
}

struct Running {
    channels: Vec<usize>,
    /// Taken once the first packet is written.
    started: Option<oneshot::Sender<()>>,
    pulses_left: u32,
    since: Instant,
    swing: Swing,
}

/// One sender's blink. It never writes the easing, so the picture runs on
/// underneath and there is nothing to put back.
pub(super) struct HuePulse {
    period: Duration,
    running: Option<Running>,
    next: Option<PulseRequest>,
    shown: Vec<HueRgb>,
}

impl HuePulse {
    pub(super) fn new(length: Duration) -> Self {
        Self {
            period: length / PULSES,
            running: None,
            next: None,
            shown: Vec::new(),
        }
    }

    /// The newest request wins and starts where the running pulse ends, so no
    /// run of presses makes the light pulse faster.
    pub(super) fn ask(&mut self, request: PulseRequest) {
        self.next = Some(request);
    }

    /// Packets are due at every tick.
    pub(super) fn is_due(&self) -> bool {
        self.running.is_some() || self.next.is_some()
    }

    /// The packet's colours, brightness applied, or `None` for the picture as
    /// it is. The end is decided here, for the packet about to go out: decided
    /// before the wait, the last tinted one would stay on a still colour until
    /// the keep-alive.
    pub(super) fn over(
        &mut self,
        channel_count: usize,
        colors: &[HueRgb],
        brightness: f32,
        now: Instant,
    ) -> Option<&[HueRgb]> {
        let mut turn = false;
        if let Some(running) = self.running.as_mut() {
            if now.saturating_duration_since(running.since) >= self.period {
                running.pulses_left -= 1;
                running.since = now;
                turn = true;
            }
        }
        if turn || self.running.is_none() {
            // Whoever asked may have given up and said so.
            let next = self.next.take().filter(|next| !next.started.is_closed());
            if let Some(next) = next {
                self.running = Some(Running {
                    channels: next.channels,
                    started: Some(next.started),
                    pulses_left: PULSES,
                    since: now,
                    swing: Swing::Dip,
                });
                turn = true;
            }
        }
        self.running.take_if(|running| running.pulses_left == 0);
        let running = self.running.as_mut()?;

        let brightness = brightness.clamp(0.0, 1.0);
        self.shown.clear();
        self.shown.extend(
            colors
                .iter()
                .take(channel_count)
                .map(|rgb| rgb.map(|v| v.clamp(0.0, 1.0) * brightness)),
        );
        // A frame may carry fewer colours than the stream has channels; the
        // encoder sends those as black.
        self.shown.resize(channel_count, [0.0; 3]);

        if turn {
            running.swing = Swing::over(&self.shown, &running.channels, brightness);
        }
        let phase = now.saturating_duration_since(running.since).as_secs_f32()
            / self.period.as_secs_f32().max(1e-6);
        let weight = (1.0 - (phase * std::f32::consts::TAU).cos()) / 2.0;
        for &channel in &running.channels {
            if let Some(rgb) = self.shown.get_mut(channel) {
                *rgb = running.swing.apply(*rgb, weight);
            }
        }
        Some(&self.shown)
    }

    /// The packet `over` was asked about is on its way. A blink whose asker
    /// gave up meanwhile ends here, unseen: its first packet weighs nothing.
    pub(super) fn sent(&mut self) {
        let started = self.running.as_mut().and_then(|run| run.started.take());
        if started.is_some_and(|started| started.send(()).is_err()) {
            self.running = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::frame::{encode_huestream_frame, HueAreaChannel, HueScreenRegion};
    use super::*;

    const LENGTH: Duration = Duration::from_millis(4_000);
    const TICK: Duration = Duration::from_millis(50);

    fn channels(count: u8) -> Vec<HueAreaChannel> {
        (0..count)
            .map(|channel_id| HueAreaChannel {
                channel_id,
                light_key: None,
                bridge_position: None,
                light_ids: vec![format!("light-{channel_id}")],
                screen_region: HueScreenRegion::Center,
                position_x: 0.0,
                position_y: 0.0,
                position_z: None,
                fixture: None,
            })
            .collect()
    }

    fn blinking(channels: &[usize]) -> (HuePulse, oneshot::Receiver<()>) {
        let mut pulse = HuePulse::new(LENGTH);
        let (request, heard) = PulseRequest::new(channels.to_vec());
        pulse.ask(request);
        (pulse, heard)
    }

    fn luminance(rgb: HueRgb) -> f64 {
        let [r, g, b] = rgb.map(f64::from);
        linear_rgb_to_xy(r, g, b).2
    }

    /// One channel's value at every tick until the blink is over.
    fn played(pulse: &mut HuePulse, picture: HueRgb, brightness: f32) -> Vec<HueRgb> {
        let from = Instant::now();
        let mut out = Vec::new();
        for tick in 0..400 {
            let Some(shown) = pulse.over(1, &[picture], brightness, from + TICK * tick) else {
                return out;
            };
            out.push(shown[0]);
        }
        panic!("the blink never ended");
    }

    /// The other lights of the area must not notice.
    #[test]
    fn channels_that_do_not_blink_keep_their_exact_bytes() {
        let area = channels(3);
        let colors = [[0.123_456, 0.9, 0.000_31], [0.5; 3], [1.0, 0.333_33, 0.071]];
        for brightness in [0.0, 0.03, 0.37, 0.500_1, 0.999, 1.0] {
            let (mut pulse, _heard) = blinking(&[1]);
            let from = Instant::now();
            let mut plain = Vec::new();
            encode_huestream_frame("area", &area, &colors, brightness, &mut plain);
            let mut touched = false;
            for tick in 0..20 {
                let shown = pulse
                    .over(area.len(), &colors, brightness, from + TICK * tick)
                    .expect("still blinking");
                let mut frame = Vec::new();
                encode_huestream_frame("area", &area, shown, 1.0, &mut frame);
                assert_eq!(frame.len(), plain.len());
                // Entries are seven bytes, after a 52-byte header.
                assert_eq!(frame[..59], plain[..59], "brightness {brightness}");
                assert_eq!(frame[66..], plain[66..], "brightness {brightness}");
                touched |= frame[59..66] != plain[59..66];
            }
            assert!(touched, "nothing blinked at brightness {brightness}");
        }
    }

    #[test]
    fn a_blink_is_three_slow_pulses_that_never_jump() {
        let (mut pulse, _heard) = blinking(&[0]);
        let light: Vec<f32> = played(&mut pulse, [0.8; 3], 1.0)
            .iter()
            .map(|rgb| rgb[0])
            .collect();

        let bottoms = light
            .windows(3)
            .filter(|w| w[1] < w[0] && w[1] <= w[2] && w[1] < 0.2)
            .count();
        assert_eq!(bottoms, 3, "{light:?}");
        let length = TICK * light.len() as u32;
        assert!(
            length >= LENGTH && length <= LENGTH + TICK * 4,
            "{length:?}"
        );
        assert!(light.iter().all(|v| *v >= 0.8 * DIP - 1e-4 && *v <= 0.8));
        let step = light
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0, f32::max);
        assert!(step <= 0.8 * 0.13, "a step of {step}");
    }

    /// A dark picture has nothing to dim, so it rises, and no further than the
    /// user's brightness within its limits.
    #[test]
    fn a_dark_light_rises_to_a_bounded_white() {
        for (brightness, top) in [(1.0, 0.25), (0.12, 0.12), (0.01, 0.05), (0.0, 0.05)] {
            let (mut pulse, _heard) = blinking(&[0]);
            let highest = played(&mut pulse, [0.0; 3], brightness)
                .iter()
                .map(|rgb| rgb[0])
                .fold(0.0, f32::max);
            assert!(
                highest <= top && highest > top * 0.95,
                "brightness {brightness}: rose to {highest}"
            );
        }
    }

    /// Judged by its largest component this blue would dip, and nobody would
    /// see it: it gives almost no light.
    #[test]
    fn a_deep_blue_rises_although_its_component_is_large() {
        let blue = [0.0, 0.0, 0.09];
        let (mut pulse, _heard) = blinking(&[0]);
        let brightest = played(&mut pulse, blue, 1.0)
            .into_iter()
            .map(luminance)
            .fold(0.0, f64::max);
        assert!(brightest > 0.2, "{brightest}, from {}", luminance(blue));
    }

    /// The picture and the brightness move under a blink. The way it goes and
    /// how far must not, until the pulse weighs nothing again.
    #[test]
    fn a_pulse_keeps_its_way_until_it_weighs_nothing() {
        let (mut pulse, _heard) = blinking(&[0]);
        let from = Instant::now();
        let period = LENGTH / PULSES;
        pulse.over(1, &[[0.0; 3]], 1.0, from).expect("starts dark");
        // Half way in, at full weight, a bright picture at a low brightness.
        let shown = pulse
            .over(1, &[[1.0; 3]], 0.1, from + period / 2)
            .expect("still blinking")[0];
        assert!(
            (shown[0] - 0.25).abs() < 1e-3,
            "rose to {} rather than the white it began with",
            shown[0]
        );

        let turn = from + period;
        let still = pulse.over(1, &[[1.0; 3]], 0.9, turn).expect("next pulse")[0];
        assert!((still[0] - 0.9).abs() < 1e-6, "the turn weighs nothing");
        let dipped = pulse
            .over(1, &[[1.0; 3]], 0.9, turn + period / 2)
            .expect("still blinking")[0];
        assert!((dipped[0] - 0.09).abs() < 1e-3, "{}", dipped[0]);
    }

    /// Its segments show different colours; they go the same way together.
    #[test]
    fn a_lights_channels_all_go_the_same_way() {
        let (mut pulse, _heard) = blinking(&[0, 1]);
        let from = Instant::now();
        let colors = [[0.9; 3], [0.01; 3]];
        pulse.over(2, &colors, 1.0, from).expect("blinking");
        let shown = pulse
            .over(2, &colors, 1.0, from + LENGTH / PULSES / 2)
            .expect("blinking");
        assert!(shown[0][0] < 0.1 && shown[1][0] < 0.01, "{shown:?}");
    }

    /// A panic in the sender thread would skip its deactivate and its shutdown
    /// signal.
    #[test]
    fn a_frame_shorter_than_the_area_and_a_channel_past_it_are_harmless() {
        let (mut pulse, _heard) = blinking(&[1, 2, 7]);
        let from = Instant::now();
        pulse.over(3, &[[0.5; 3]], 1.0, from).expect("blinking");
        let shown = pulse
            .over(3, &[[0.5; 3]], 1.0, from + LENGTH / PULSES / 2)
            .expect("blinking");
        assert_eq!(shown.len(), 3);
        assert_eq!(shown[0], [0.5; 3]);
        assert!((shown[2][0] - RISE_MAX).abs() < 1e-3);
        let longer = [[0.5; 3]; 5];
        assert_eq!(
            pulse.over(3, &longer, 1.0, from).expect("blinking").len(),
            3
        );
    }

    /// Presses never make a light pulse faster: the next one waits for the
    /// running pulse to end, and only the newest is kept.
    #[test]
    fn another_press_starts_where_the_running_pulse_ends() {
        let (mut pulse, mut first) = blinking(&[0]);
        let from = Instant::now();
        let picture = [[0.8; 3]; 3];
        pulse.over(3, &picture, 1.0, from).expect("blinking");
        pulse.sent();
        assert!(first.try_recv().is_ok());

        let (second, mut dropped) = PulseRequest::new(vec![1]);
        let (third, mut kept) = PulseRequest::new(vec![2]);
        pulse.ask(second);
        pulse.ask(third);
        assert!(matches!(
            dropped.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        ));

        let half = LENGTH / PULSES / 2;
        let shown = pulse.over(3, &picture, 1.0, from + half).expect("blinking");
        assert!(shown[0][0] < 0.1 && shown[2] == [0.8; 3], "{shown:?}");
        pulse.sent();
        assert!(kept.try_recv().is_err(), "not started yet");

        let turn = from + LENGTH / PULSES;
        let shown = pulse.over(3, &picture, 1.0, turn).expect("blinking");
        assert_eq!(shown, picture, "the first light is let go at no weight");
        pulse.sent();
        assert!(kept.try_recv().is_ok());
        let shown = pulse.over(3, &picture, 1.0, turn + half).expect("blinking");
        assert!(shown[0] == [0.8; 3] && shown[2][0] < 0.1, "{shown:?}");
    }

    /// The command answered "did not blink"; the light must not blink then.
    #[test]
    fn a_request_nobody_waits_for_never_starts() {
        let (mut pulse, heard) = blinking(&[0]);
        drop(heard);
        assert!(pulse.over(1, &[[0.8; 3]], 1.0, Instant::now()).is_none());
        assert!(!pulse.is_due());
    }

    /// The wait can also end between the check and the write.
    #[test]
    fn a_blink_given_up_on_during_its_first_packet_goes_no_further() {
        let (mut pulse, heard) = blinking(&[0]);
        let from = Instant::now();
        let picture = [[0.8; 3]];
        let first = pulse.over(1, &picture, 1.0, from).expect("starting");
        assert_eq!(first, picture, "nothing to see yet");
        drop(heard);
        pulse.sent();
        assert!(pulse
            .over(1, &picture, 1.0, from + LENGTH / PULSES / 2)
            .is_none());
    }
}
