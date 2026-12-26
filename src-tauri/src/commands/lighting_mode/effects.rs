//! The Effect mode's engine: a pattern evaluated at every light the worker
//! drives, coloured through a palette. It replaces the screen the v1 effects
//! drew and sampled, which averaged a rainbow to grey on a few Hue lamps —
//! docs/architecture/capture-and-pipeline.md ("Effects").

pub(super) mod catalogue;
mod emitters;
mod noise;
mod palette;
mod patterns;
#[cfg(test)]
mod screen_angle_tests;

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::models::room_map::RoomSampling;

use super::config::{unix_ms_now, EffectId, EffectPayload};
use super::effect_source::EffectLiveSlot;
use catalogue::palette_for;
pub(crate) use emitters::Places;
use emitters::{emitters_at, screen_in_room, Bounds, Emitter};
use palette::Palette;
use patterns::{EffectClock, Frame};

#[cfg(test)]
pub(crate) use catalogue::hex_bytes;
#[cfg(test)]
pub(crate) use catalogue::{palette_for as palette_for_test, CATALOGUE, CATALOGUE_JSON};
#[cfg(test)]
pub(crate) use palette::{bytes_from_linear as bytes_from_linear_test, Palette as PaletteTest};
#[cfg(test)]
pub(crate) use patterns::{comet_colour_phase, daylight};

/// Where an effect has got to, kept on the runtime owner so a worker rebuild —
/// a layout or output change — carries on instead of starting over.
#[derive(Debug, Default)]
pub(crate) struct EffectClockState {
    loops: f64,
}

#[cfg(test)]
impl EffectClockState {
    pub(crate) fn loops(&self) -> f64 {
        self.loops
    }

    pub(crate) fn set_loops(&mut self, loops: f64) {
        self.loops = loops;
    }
}

pub(crate) type EffectClockSlot = Arc<Mutex<EffectClockState>>;

/// What the worker's pipeline needs to draw an effect: the payload a retune
/// replaces in place, and the clock.
#[derive(Clone)]
pub(crate) struct EffectDraw {
    pub live: EffectLiveSlot,
    pub clock: EffectClockSlot,
}

/// Seconds per loop at speed 0 and at speed 1; between them the period moves
/// on a log scale, so each step of the slider feels like the same change.
fn period_range(id: EffectId) -> (f32, f32) {
    match id {
        EffectId::Wave => (40.0, 3.0),
        EffectId::Cycle => (90.0, 4.0),
        EffectId::Breathe => (12.0, 1.5),
        EffectId::Candle => (1.6, 0.2),
        EffectId::Fireplace => (2.5, 0.3),
        EffectId::Drift => (60.0, 6.0),
        EffectId::Gradient => (120.0, 20.0),
        EffectId::Ocean => (30.0, 4.0),
        EffectId::Aurora => (40.0, 5.0),
        EffectId::Twinkle => (8.0, 1.0),
        EffectId::Comet => (20.0, 1.5),
        EffectId::Scanner => (12.0, 1.0),
        EffectId::Chase => (20.0, 1.5),
        EffectId::Plasma => (60.0, 5.0),
        EffectId::Sunrise | EffectId::NaturalLight => (60.0, 60.0),
    }
}

pub(crate) fn loops_per_sec(id: EffectId, speed: f32) -> f32 {
    let (slow, fast) = period_range(id);
    let speed = if speed.is_finite() {
        speed.clamp(0.0, 1.0)
    } else {
        0.5
    };
    1.0 / (slow * (fast / slow).powf(speed))
}

/// A stall (a sleeping laptop, a debugger) does not skip the effect ahead.
const MAX_STEP: Duration = Duration::from_millis(500);
/// Local time is read this often, not per frame.
const DAY_CLOCK_EVERY: Duration = Duration::from_secs(5);

fn day_hours_now() -> f32 {
    use chrono::Timelike;
    let now = chrono::Local::now();
    now.hour() as f32 + now.minute() as f32 / 60.0 + now.second() as f32 / 3600.0
}

/// The lights of one worker, resolved once and again when the room or the Hue
/// channels change.
struct Lights {
    /// By light, in the order `draw` is given them.
    emitters: Vec<Vec<Emitter>>,
    bounds: Bounds,
}

/// The pipeline's effect stage: advances the clock and colours every light.
/// A steady step allocates nothing: the payload is copied only when a retune
/// changed it, the palette only then rebuilt, and every light is drawn into a
/// buffer that keeps its capacity.
pub(crate) struct EffectStage {
    draw: EffectDraw,
    lights: Option<Lights>,
    last_step: Option<Instant>,
    day_hours: f32,
    day_read: Option<Instant>,
    effect: EffectPayload,
    palette: Palette,
    wall_anchor: Option<(Instant, u64)>,
    drawn: Vec<Vec<[f32; 3]>>,
}

impl EffectStage {
    pub(crate) fn new(draw: EffectDraw) -> Self {
        let effect = draw
            .live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let palette = palette_for(&effect);
        Self {
            draw,
            lights: None,
            last_step: None,
            day_hours: 12.0,
            day_read: None,
            effect,
            palette,
            wall_anchor: None,
            drawn: Vec::new(),
        }
    }

    /// The least `light` shows on the wire before brightness, when it is a few whole lamps.
    pub(crate) fn wire_floor(&self, light: usize) -> Option<f32> {
        let lights = self.lights.as_ref()?;
        patterns::sparse_wire_floor(&lights.emitters[light], self.effect.brightness)
    }

    /// The room or a light's places changed: resolve the lights again.
    pub(crate) fn invalidate(&mut self) {
        self.lights = None;
    }

    /// Takes a retune's payload, copying it only when it changed.
    fn follow_retune(&mut self) {
        let live = self
            .draw
            .live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if *live == self.effect {
            return;
        }
        let repaint = live.id != self.effect.id
            || live.palette != self.effect.palette
            || live.colors != self.effect.colors;
        self.effect.clone_from(&live);
        drop(live);
        if repaint {
            self.palette = palette_for(&self.effect);
        }
    }

    fn advance_clock(&mut self, now: Instant) -> EffectClock {
        let dt = self
            .last_step
            .map_or(Duration::ZERO, |at| now.saturating_duration_since(at))
            .min(MAX_STEP)
            .as_secs_f64();
        self.last_step = Some(now);
        if self
            .day_read
            .is_none_or(|at| now.saturating_duration_since(at) >= DAY_CLOCK_EVERY)
        {
            self.day_hours = day_hours_now();
            self.day_read = Some(now);
        }
        let mut state = self
            .draw
            .clock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.loops += dt * f64::from(loops_per_sec(self.effect.id, self.effect.speed));
        let loops = state.loops;
        drop(state);
        EffectClock {
            loops,
            unix_ms: self.unix_ms_at(now),
            day_hours: self.day_hours,
        }
    }

    /// Wall time at the monotonic `now`, from one anchor taken at the first
    /// step, so steps driven by a test clock move it the same way.
    fn unix_ms_at(&mut self, now: Instant) -> u64 {
        let (at, unix) = *self.wall_anchor.get_or_insert_with(|| (now, unix_ms_now()));
        unix + now.saturating_duration_since(at).as_millis() as u64
    }

    /// One step at `now`: every light's zones in the order of its places, sRGB codes
    /// from 0 to 255. Where they are is asked once, until `invalidate`.
    pub(crate) fn draw<'a>(
        &mut self,
        now: Instant,
        places: impl Iterator<Item = Places<'a>>,
        room: Option<&RoomSampling>,
    ) -> &[Vec<[f32; 3]>] {
        self.follow_retune();
        let clock = self.advance_clock(now);
        if self.lights.is_none() {
            let screen = screen_in_room(room.and_then(RoomSampling::geometry));
            let mut before = 0;
            let emitters: Vec<Vec<Emitter>> = places
                .map(|places| {
                    let emitters = emitters_at(places, before, room, &screen);
                    before += emitters.len() as u32;
                    emitters
                })
                .collect();
            let bounds = Bounds::over(emitters.iter().flatten(), screen);
            self.lights = Some(Lights { emitters, bounds });
        }
        let lights = self.lights.as_ref().expect("set above");
        let frame = Frame {
            effect: &self.effect,
            palette: &self.palette,
            clock,
            bounds: &lights.bounds,
        };
        self.drawn.resize_with(lights.emitters.len(), Vec::new);
        for (light, drawn) in lights.emitters.iter().zip(&mut self.drawn) {
            frame.render_into(light, drawn);
        }
        &self.drawn
    }
}
