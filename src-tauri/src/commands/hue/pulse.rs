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
