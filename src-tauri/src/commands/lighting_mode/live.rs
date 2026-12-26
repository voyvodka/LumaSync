//! Settings a running worker re-reads instead of restarting: the ambilight
//! atomics, the colour correction and the room geometry.

use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use super::config::AmbilightPayload;
use crate::commands::ambilight_capture::{LatestFrame, WorkerWake};
use crate::commands::hue_intensity::LightingSmoothingPreset;
use crate::commands::led_output::{ColorCorrectionConfig, LedColorOrder};
use crate::models::room_map::RoomSampling;

/// Live-tunable settings shared between the owner and the running ambilight worker.
///
/// Updated in-place when the user changes ambilight settings (brightness, black
/// border detection) while the mode is already active, so the worker never
/// needs to be stopped/restarted just for a setting tweak. This prevents
/// the macOS SCStream rapid stop/recreate cycle that causes crashes.
pub(crate) struct AmbilightLiveSettings {
    /// Brightness as f32 bit pattern stored in an AtomicU32.
    brightness: AtomicU32,
    black_border_detection: AtomicBool,
    /// Unified EWMA smoothing alpha as f32 bit pattern. Range [0.05, 1.0].
    /// Drives both USB and Hue output sinks — single source of truth.
    /// Populated from `LightingSmoothingPreset.coefficient()` when a preset
    /// is set; falls back to the raw `smoothing_alpha` slider value.
    smoothing_alpha: AtomicU32,
    /// Saturation factor as f32 bit pattern. Range [0.5, 2.0]. 1.0 = identity.
    saturation: AtomicU32,
    /// `LedColorOrder as u8`. Set from every apply, running or starting.
    color_order: AtomicU8,
    output_delay_ms: AtomicU16,
    correction: Arc<ColorCorrectionLive>,
    wake: WorkerWake,
}

impl AmbilightLiveSettings {
    /// What a worker starts with. The preset counts from the first frame on, over the raw slider
    /// value. `correction` is the runtime's own cell, which outlives the worker.
    pub(super) fn for_payload(
        cfg: &AmbilightPayload,
        correction: Arc<ColorCorrectionLive>,
    ) -> Arc<Self> {
        let live = Self::over(
            cfg.brightness,
            cfg.black_border_detection,
            0.35,
            1.0,
            correction,
        );
        write_payload(&live, cfg);
        live
    }

    /// A worker's settings with no runtime around it.
    #[cfg(test)]
    pub(super) fn new(
        brightness: f32,
        black_border_detection: bool,
        smoothing_alpha: f32,
        saturation: f32,
    ) -> Arc<Self> {
        Self::over(
            brightness,
            black_border_detection,
            smoothing_alpha,
            saturation,
            ColorCorrectionLive::new(ColorCorrectionConfig::default()),
        )
    }

    fn over(
        brightness: f32,
        black_border_detection: bool,
        smoothing_alpha: f32,
        saturation: f32,
        correction: Arc<ColorCorrectionLive>,
    ) -> Arc<Self> {
        let clamped_alpha = smoothing_alpha.clamp(0.05, 1.0);
        Arc::new(Self {
            brightness: AtomicU32::new(brightness.to_bits()),
            black_border_detection: AtomicBool::new(black_border_detection),
            smoothing_alpha: AtomicU32::new(clamped_alpha.to_bits()),
            saturation: AtomicU32::new(saturation.clamp(0.5, 2.0).to_bits()),
            color_order: AtomicU8::new(LedColorOrder::Rgb as u8),
            output_delay_ms: AtomicU16::new(0),
            correction,
            wake: WorkerWake::default(),
        })
    }

    /// Every change from here on wakes the worker that waits on `slot`.
    pub(super) fn wakes(&self, slot: Option<&Arc<LatestFrame>>) {
        self.wake.attach(slot);
        self.correction.wakes(slot);
    }

    pub(super) fn correction(&self) -> &ColorCorrectionLive {
        &self.correction
    }

    pub(super) fn read_color_order(&self) -> LedColorOrder {
        LedColorOrder::from_u8(self.color_order.load(Ordering::Relaxed))
    }

    pub(super) fn store_color_order(&self, order: LedColorOrder) {
        self.color_order.store(order as u8, Ordering::Relaxed);
        self.wake.poke();
    }

    /// How long every light is held back, as the user asked.
    pub(super) fn read_output_delay(&self) -> Duration {
        Duration::from_millis(self.output_delay_ms.load(Ordering::Relaxed).into())
    }

    pub(super) fn hold_back(&self, delay_ms: u16) {
        self.output_delay_ms.store(delay_ms, Ordering::Relaxed);
        self.wake.poke();
    }

    pub(super) fn read_brightness(&self) -> f32 {
        f32::from_bits(self.brightness.load(Ordering::Relaxed))
    }

    pub(super) fn read_black_border_detection(&self) -> bool {
        self.black_border_detection.load(Ordering::Relaxed)
    }

    pub(super) fn read_smoothing_alpha(&self) -> f32 {
        f32::from_bits(self.smoothing_alpha.load(Ordering::Relaxed))
    }

    pub(super) fn read_saturation(&self) -> f32 {
        f32::from_bits(self.saturation.load(Ordering::Relaxed))
    }

    pub(super) fn update(
        &self,
        brightness: f32,
        black_border_detection: bool,
        smoothing_alpha: f32,
        saturation: f32,
        smoothing_preset: Option<LightingSmoothingPreset>,
    ) {
        // Resolve unified alpha: preset takes priority over raw slider value.
        // Both USB and Hue sinks read `smoothing_alpha` — single source.
        let resolved_alpha = match smoothing_preset {
            Some(preset) => preset.coefficient(),
            None => smoothing_alpha.clamp(0.05, 1.0),
        };
        self.brightness
            .store(brightness.to_bits(), Ordering::Relaxed);
        self.black_border_detection
            .store(black_border_detection, Ordering::Relaxed);
        self.smoothing_alpha
            .store(resolved_alpha.clamp(0.05, 1.0).to_bits(), Ordering::Relaxed);
        self.saturation
            .store(saturation.clamp(0.5, 2.0).to_bits(), Ordering::Relaxed);
        self.wake.poke();
    }
}

/// Writes an Ambilight payload into a running worker's atomics. Shared by the
/// `apply_mode_change` fast path and `retune_lighting`.
pub(super) fn retune_ambilight_live(live: &AmbilightLiveSettings, cfg: &AmbilightPayload) {
    write_payload(live, cfg);
    log::info!(
        "[ambilight-live-update] brightness={:.3} smoothing={:.3} saturation={:.3} black_border={} preset={:?}",
        cfg.brightness,
        cfg.smoothing_alpha.unwrap_or_else(|| live.read_smoothing_alpha()),
        live.read_saturation(),
        cfg.black_border_detection,
        cfg.lighting_smoothing_preset.or(cfg.hue_intensity_preset),
    );
}

fn write_payload(live: &AmbilightLiveSettings, cfg: &AmbilightPayload) {
    // None-preservation: when the incoming payload omits saturation
    // or smoothing_alpha (e.g. brightness-only slider tweak from the
    // frontend), keep the currently running atomic value instead of
    // resetting to defaults. The previous unwrap_or(1.0)/(0.35) path
    // silently clobbered user-tuned values on every brightness move.
    let next_smoothing_alpha = cfg
        .smoothing_alpha
        .unwrap_or_else(|| live.read_smoothing_alpha());
    let next_saturation = cfg.saturation.unwrap_or_else(|| live.read_saturation());
    if let Some(delay_ms) = cfg.output_delay_ms {
        live.output_delay_ms.store(delay_ms, Ordering::Relaxed);
    }
    live.update(
        cfg.brightness,
        cfg.black_border_detection,
        next_smoothing_alpha,
        next_saturation,
        cfg.lighting_smoothing_preset.or(cfg.hue_intensity_preset),
    );
}

/// A setting too large for an atomic, shared with the running ambilight worker,
/// so a drag retunes it in place — same role as `TestPatternLive`. The worker
/// reads `generation` once per frame and takes the lock only when it moved.
/// The generation is also stored under the lock, and that copy is the one the
/// worker records as seen: a relaxed load can run ahead of the data, and a
/// stale read then retries next frame instead of being marked current.
pub(crate) struct LiveCell<T> {
    generation: AtomicU64,
    slot: Mutex<(u64, T)>,
    wake: WorkerWake,
}

/// Where the lights sit in the room, which moves what each Hue channel samples.
pub(super) type RoomGeometryLive = LiveCell<Option<RoomSampling>>;

/// The one colour correction every light shares.
pub(crate) type ColorCorrectionLive = LiveCell<ColorCorrectionConfig>;

impl<T: Clone> LiveCell<T> {
    pub(super) fn new(value: T) -> Arc<Self> {
        Arc::new(Self {
            generation: AtomicU64::new(0),
            slot: Mutex::new((0, value)),
            wake: WorkerWake::default(),
        })
    }

    /// Every publish from here on wakes the worker that waits on `slot`.
    pub(super) fn wakes(&self, slot: Option<&Arc<LatestFrame>>) {
        self.wake.attach(slot);
    }

    pub(super) fn publish(&self, value: T) {
        self.write(self.lock(), value);
    }

    /// `true` when `value` was another one than the worker already has.
    pub(super) fn publish_changed(&self, value: &T) -> bool
    where
        T: PartialEq,
    {
        let slot = self.lock();
        if slot.1 == *value {
            return false;
        }
        self.write(slot, value.clone());
        true
    }

    fn lock(&self) -> MutexGuard<'_, (u64, T)> {
        self.slot.lock().unwrap_or_else(|err| err.into_inner())
    }

    fn write(&self, mut slot: MutexGuard<'_, (u64, T)>, value: T) {
        let next = slot.0.wrapping_add(1);
        *slot = (next, value);
        self.generation.store(next, Ordering::Relaxed);
        drop(slot);
        self.wake.poke();
    }

    pub(super) fn generation(&self) -> u64 {
        self.generation.load(Ordering::Relaxed)
    }

    pub(super) fn snapshot(&self) -> (u64, T) {
        self.lock().clone()
    }
}
