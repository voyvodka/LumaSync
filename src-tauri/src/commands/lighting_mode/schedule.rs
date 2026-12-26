//! When each output of the worker is served. Every strip keeps its own pace (`StripPace`); Hue's
//! targets, the pages' frames and the cost of a run without strips are kept here.
//! docs/architecture/output-timing.md, "Every output has its own beat".

use std::time::{Duration, Instant};

use super::borrowed::LAMP_FRAME_INTERVAL_MS;
use super::pacing::{resolve_quality_config, AmbilightWorkerQualityState, StripPace};
use crate::commands::led_output::StripWire;
use crate::commands::runtime_quality::SendBeat;

/// Hue is handed its target at twice the sender's 50 ms rate, so the one it
/// picks up is never more than half a tick old.
const HUE_TARGET_INTERVAL: Duration = Duration::from_millis(25);

/// While nothing moves everything goes out again this often: WLED leaves the live mode without
/// packets, and an Adalight sketch turns its strip off. It also bounds what a change that woke nobody
/// is late by.
pub(super) const REST_REFRESH: Duration = Duration::from_millis(500);

const TWIN_FRAME_INTERVAL: Duration = Duration::from_millis(LAMP_FRAME_INTERVAL_MS);

/// What one step of the outputs is for.
#[derive(Clone, Copy, Debug)]
pub(super) struct Turn {
    /// Every light has arrived at its colour.
    pub(super) rests: bool,
    /// The outputs that have their last colours get them again.
    pub(super) refreshes: bool,
}

impl Turn {
    /// Between two steps, with nothing moving.
    pub(super) const AT_REST: Self = Self {
        rests: true,
        refreshes: false,
    };
}

pub(super) struct OutputSchedule {
    /// With no strip, a Hue-only gate keeps the capture cost for the latency report.
    hue_only: Option<AmbilightWorkerQualityState>,
    hue: SendBeat,
    lamps: SendBeat,
    rests: bool,
    /// One moment for all of them, so that several outputs at rest cost one wake.
    refresh_at: Option<Instant>,
    /// Hue and the pages have what they rest on. Once is enough: neither can lose it on the way.
    hue_is_quiet: bool,
    lamps_are_quiet: bool,
    /// The 3D room's frames. They ask for no step of the outputs, so that a page that looks changes
    /// nothing about when a light is sent to: the room is served by the steps there are.
    room: SendBeat,
    room_is_quiet: bool,
}

impl OutputSchedule {
    pub(super) fn new(has_strips: bool) -> Self {
        Self {
            hue_only: (!has_strips).then(|| {
                AmbilightWorkerQualityState::new(
                    resolve_quality_config(&None, 0, StripWire::default()).0,
                )
            }),
            hue: SendBeat::default(),
            lamps: SendBeat::default(),
            rests: false,
            refresh_at: None,
            hue_is_quiet: false,
            lamps_are_quiet: false,
            room: SendBeat::default(),
            room_is_quiet: false,
        }
    }

    /// Something an output is sent has changed: each is served at its beat again.
    pub(super) fn stir<'a>(&mut self, strips: impl Iterator<Item = &'a mut StripPace>) {
        strips.for_each(StripPace::stir);
        self.hue_is_quiet = false;
        self.lamps_are_quiet = false;
        self.room_is_quiet = false;
    }

    /// A step of the outputs begins, with every light where it will be until the next one.
    pub(super) fn begin(&mut self, now: Instant, rests: bool) -> Turn {
        let refreshes = rests && self.refresh_at.is_some_and(|at| now >= at);
        self.rests = rests;
        self.refresh_at = Some(now + REST_REFRESH);
        Turn { rests, refreshes }
    }

    /// A step at rest that none of these outputs is due for, but a light with a thread of its own. It
    /// does not put off their refresh: a strip that is sent nothing for long goes dark by itself.
    pub(super) fn passes(&self) -> Turn {
        Turn {
            rests: true,
            refreshes: false,
        }
    }

    /// `due`, or for an output with nothing left to be told the refresh.
    fn due_or_refresh(&self, is_quiet: bool, due: Instant) -> Instant {
        self.refresh_at
            .filter(|_| self.rests && is_quiet)
            .unwrap_or(due)
    }

    /// The first frames took `ms` to send, whichever strips took one.
    pub(super) fn note_warm_up<'a>(
        &mut self,
        strips: impl Iterator<Item = &'a mut StripPace>,
        ms: f32,
    ) {
        for strip in strips {
            strip.note_cost(0.0, ms);
        }
        if let Some(gate) = self.hue_only.as_mut() {
            gate.observe_capture_and_send_cost(0.0, ms);
        }
    }

    /// A new frame took `capture_ms` to read and analyse, and each strip its own time to send.
    pub(super) fn note_frame<'a>(
        &mut self,
        strips: impl Iterator<Item = &'a mut StripPace>,
        capture_ms: f32,
    ) {
        for strip in strips {
            strip.note_cost(capture_ms, strip.send_ms);
        }
        if let Some(gate) = self.hue_only.as_mut() {
            gate.observe_capture_and_send_cost(capture_ms, 0.0);
        }
    }

    /// What the latency telemetry reports: the slowest strip's capture and send cost, or the
    /// Hue-only gate's with no strip.
    pub(super) fn cost_ms<'a>(&self, strips: impl Iterator<Item = &'a StripPace>) -> f32 {
        strips
            .map(StripPace::cost_ms)
            .chain(
                self.hue_only
                    .iter()
                    .map(AmbilightWorkerQualityState::observed_cost_ms),
            )
            .fold(0.0, f32::max)
    }

    /// When a frame the app draws is due: with the first strip, or with none the next target for Hue.
    pub(super) fn frame_due<'a>(
        &self,
        strips: impl Iterator<Item = &'a StripPace>,
        now: Instant,
    ) -> Instant {
        strips
            .map(|strip| strip.due(now))
            .min()
            .unwrap_or_else(|| self.hue.due(now))
    }

    /// When whatever is due first is due. Each of them takes its turn on the step that follows, or
    /// the loop would come straight back.
    pub(super) fn next<'a>(
        &self,
        strips: impl Iterator<Item = &'a StripPace>,
        hue_streams: bool,
        lamps_watched: bool,
        now: Instant,
    ) -> Instant {
        let hue = self.due_or_refresh(self.hue_is_quiet, self.hue.due(now));
        let mut next = strips
            .map(|strip| self.due_or_refresh(strip.is_quiet(), strip.due(now)))
            .min()
            .unwrap_or(hue);
        if hue_streams {
            next = next.min(hue);
        }
        if lamps_watched {
            next = next.min(self.due_or_refresh(self.lamps_are_quiet, self.lamps.due(now)));
        }
        next
    }

    /// `new_target` is served at once, whenever the last one went.
    pub(super) fn take_hue_turn(&mut self, now: Instant, turn: Turn, new_target: bool) -> bool {
        let out_of_turn = new_target || turn.refreshes;
        let taken = take(
            &mut self.hue,
            &mut self.hue_is_quiet,
            now,
            turn,
            HUE_TARGET_INTERVAL,
        );
        if !taken && out_of_turn {
            self.hue.restart(now, HUE_TARGET_INTERVAL);
        }
        taken || out_of_turn
    }

    pub(super) fn take_lamp_turn(&mut self, now: Instant, turn: Turn) -> bool {
        take(
            &mut self.lamps,
            &mut self.lamps_are_quiet,
            now,
            turn,
            TWIN_FRAME_INTERVAL,
        ) || turn.refreshes
    }

    /// `every` is how often the room is given a frame.
    pub(super) fn take_room_turn(&mut self, now: Instant, turn: Turn, every: Duration) -> bool {
        take(&mut self.room, &mut self.room_is_quiet, now, turn, every) || turn.refreshes
    }

    /// When the room is to be told where the lights came to rest: the step that brought them there can
    /// be too early for it, and the next one is half a second away. `None` while they move.
    pub(super) fn room_due(&self, now: impl FnOnce() -> Instant) -> Option<Instant> {
        (self.rests && !self.room_is_quiet).then(|| self.room.due(now()))
    }
}

/// A turn of an output that is told what it rests on once.
fn take(
    beat: &mut SendBeat,
    is_quiet: &mut bool,
    now: Instant,
    turn: Turn,
    interval: Duration,
) -> bool {
    if turn.rests && *is_quiet {
        return false;
    }
    let taken = beat.take(now, interval, interval / 2);
    *is_quiet = taken && turn.rests;
    taken
}
