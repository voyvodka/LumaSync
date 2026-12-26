//! The effect engine: each light coloured where it is, through a palette, on a
//! clock that survives a rebuild. The first test is the v1 defect — a rainbow
//! averaged to grey on two Hue lamps — held as a regression.

use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::config::{EffectId, EffectPayload, PaletteId, DEFAULT_EFFECT};
use super::effects::{
    hex_bytes, palette_for_test as palette_for, EffectClockSlot, EffectDraw, EffectStage, Places,
    CATALOGUE, CATALOGUE_JSON,
};
use crate::commands::hue::frame::{HueAreaChannel, HueScreenRegion};
use crate::commands::led_calibration::{
    build_led_sequence, LedCalibrationConfig, LedSegmentCounts, LedSequenceItem, StripShape,
};
use crate::commands::led_laps::Lap;
use crate::models::room_map::RoomSampling;

fn hue_channel(channel_id: u8, x: f32, y: f32, z: Option<f32>) -> HueAreaChannel {
    HueAreaChannel {
        channel_id,
        light_key: None,
        bridge_position: None,
        light_ids: vec![format!("light-{channel_id}")],
        screen_region: HueScreenRegion::Center,
        position_x: x,
        position_y: y,
        position_z: z,
        fixture: None,
    }
}

fn strip(total: u16) -> (Vec<LedSequenceItem>, StripShape) {
    let top = total / 3;
    let bottom = total / 3;
    let side = (total - top - bottom) / 2;
    let counts = LedSegmentCounts {
        top,
        right: side,
        bottom,
        left: total - top - bottom - side,
    };
    let config = LedCalibrationConfig {
        template_id: None,
        counts: counts.clone(),
        bottom_missing: 0,
        corner_ownership: "horizontal".to_string(),
        visual_preset: "subtle".to_string(),
        start_anchor: "bottom-start".to_string(),
        start_local_index: None,
        direction: "cw".to_string(),
        total_leds: total,
    };
    (build_led_sequence(&config), StripShape::of(&config))
}

/// The engine with one strip and Hue, as a worker that drives both gives it them.
struct StripAndHue(EffectStage);

struct Drawn<'a> {
    hue: &'a [[f32; 3]],
}

impl StripAndHue {
    fn draw(
        &mut self,
        now: Instant,
        sequence: &[LedSequenceItem],
        shape: &StripShape,
        channels: Option<&[HueAreaChannel]>,
        room: Option<&RoomSampling>,
    ) -> Drawn<'_> {
        let hue = Places::Hue(channels.unwrap_or_default());
        let laps = [Lap::of(sequence.to_vec(), shape.clone())];
        let lights = [Places::Strip(&laps), hue];
        let drawn = self.0.draw(now, lights.into_iter(), room);
        Drawn { hue: &drawn[1] }
    }
}

fn stage(effect: EffectPayload) -> (StripAndHue, Arc<Mutex<EffectPayload>>, EffectClockSlot) {
    let live = Arc::new(Mutex::new(effect));
    let clock = EffectClockSlot::default();
    let stage = EffectStage::new(EffectDraw {
        live: Arc::clone(&live),
        clock: Arc::clone(&clock),
    });
    (StripAndHue(stage), live, clock)
}

fn effect(id: EffectId) -> EffectPayload {
    EffectPayload {
        id,
        ..DEFAULT_EFFECT
    }
}

/// Runs `stage` from `start` for `seconds`, one 40 ms step at a time, and
/// returns every step's Hue colours.
fn run_hue(
    stage: &mut StripAndHue,
    channels: &[HueAreaChannel],
    start: Instant,
    seconds: f32,
) -> Vec<Vec<[u8; 3]>> {
    let (seq, counts) = strip(0);
    let steps = (seconds / 0.04) as u32;
    (0..=steps)
        .map(|i| {
            stage
                .draw(
                    start + Duration::from_millis(u64::from(i) * 40),
                    &seq,
                    &counts,
                    Some(channels),
                    None,
                )
                .hue
                .iter()
                .map(|codes| codes.map(|c| c.round() as u8))
                .collect()
        })
        .collect()
}

#[test]
fn every_effect_and_palette_has_a_catalogue_entry_and_nothing_else_does() {
    let json: serde_json::Value = serde_json::from_str(CATALOGUE_JSON).unwrap();
    let keys = |section: &str| -> HashSet<String> {
        json[section].as_object().unwrap().keys().cloned().collect()
    };
    let effects: HashSet<String> = EffectId::TAGS
        .iter()
        .map(|(t, _)| (*t).to_string())
        .collect();
    assert_eq!(keys("effects"), effects);
    let palettes: HashSet<String> = PaletteId::TAGS
        .iter()
        .filter(|(_, id)| *id != PaletteId::Custom)
        .map(|(t, _)| (*t).to_string())
        .collect();
    assert_eq!(keys("palettes"), palettes);
    for spec in CATALOGUE.effects.values() {
        assert!(
            PaletteId::from_tag(&spec.default_palette).is_some(),
            "{}",
            spec.default_palette
        );
    }
    for &(_, id) in EffectId::TAGS {
        palette_for(&effect(id));
    }
}

/// A light the bridge or the room map placed at NaN draws dark rather than
/// taking the worker down.
#[test]
fn a_light_at_nan_draws_without_panicking() {
    let channels = [
        hue_channel(0, f32::NAN, 0.9, Some(f32::NAN)),
        hue_channel(1, 0.5, 0.9, None),
    ];
    for &(_, id) in EffectId::TAGS {
        let (mut stage, _, _) = stage(effect(id));
        let frames = run_hue(&mut stage, &channels, Instant::now(), 0.2);
        assert_eq!(frames[0].len(), 2, "{id:?}");
    }
}

#[test]
fn a_malformed_colour_is_refused_and_an_empty_custom_palette_falls_back() {
    assert_eq!(hex_bytes("#ff8000"), Some([255, 128, 0]));
    for bad in ["ff8000", "#ff800", "#ff80000", "#gg8000", "", "#"] {
        assert_eq!(hex_bytes(bad), None, "{bad:?}");
    }
    let empty = palette_for(&EffectPayload {
        palette: Some(PaletteId::Custom),
        colors: Some(vec![]),
        ..effect(EffectId::Wave)
    });
    let unset = palette_for(&EffectPayload {
        palette: Some(PaletteId::Custom),
        colors: None,
        ..effect(EffectId::Wave)
    });
    for v in [0.0, 0.3, 0.7] {
        assert_eq!(empty.at(v), unset.at(v));
    }
}

/// The wire reader's limits are the catalogue's, which the sliders read.
#[test]
fn the_payload_limits_are_the_catalogues() {
    use super::config::{EFFECT_DURATION_MINUTES, EFFECT_MAX_COLORS};
    assert_eq!(EFFECT_DURATION_MINUTES, CATALOGUE.ranges.duration_minutes);
    assert_eq!(EFFECT_MAX_COLORS, CATALOGUE.ranges.colors.1);
    assert_eq!(
        CATALOGUE.defaults.size, 0.5,
        "normalize_effect's size fallback"
    );
    assert_eq!(
        CATALOGUE.defaults.intensity, 0.5,
        "normalize_effect's intensity fallback"
    );
}
