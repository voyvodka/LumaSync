//! What each LED of a strip reads of the picture: what is beside it round the screen or behind it, or for a strip
//! that runs elsewhere in the room the part nearest to it, as a lamp there has it.
//! docs/architecture/device-output.md, "How a strip is laid"; picture-quality.md, "A strip away from the screen"

use super::frame_pipeline::{strip_topology_for, Reads};
use super::sampling::soft::SEGMENT;
use super::sampling::{SampleWindow, SYNTHETIC_SAMPLE_WINDOW};
use super::strip_set::StripSpec;
use super::usb_output::UsbOutputPlan;
use crate::commands::ambilight_scene::LightTopology;
use crate::commands::led_laps::{Laid, Zigzag};
use crate::commands::room_affinity::room_aware_samples_at;
use crate::models::room_map::{RoomRun, RoomSampling};
use crate::models::strip_tape::StripRun;

#[derive(Clone, Debug)]
pub(super) struct StripInRoom {
    id: Option<String>,
    port: Option<String>,
    laid: Laid,
    window: SampleWindow,
    lit: usize,
    /// On all of it, lit or not.
    said: usize,
}

impl StripInRoom {
    pub(super) fn of(spec: &StripSpec, laid: Laid, window: SampleWindow, lit: u16) -> Self {
        let lit = usize::from(lit);
        Self {
            id: spec.id.clone(),
            port: match &spec.plan {
                Some(UsbOutputPlan::Serial(port)) => Some(port.clone()),
                _ => None,
            },
            laid,
            window,
            lit,
            said: StripRun::of(lit, spec.wire.tape, 0).said,
        }
    }

    /// Behind the screen without a `room`, and in one that has the strip there or does not say where it runs.
    pub(super) fn reads(&self, room: Option<&RoomSampling>) -> (Reads, LightTopology) {
        if let Some(reads) = room.and_then(|room| self.along_its_run(room)) {
            // What they look at overlaps, as with the lamps.
            return (reads, LightTopology::Apart);
        }
        match &self.laid {
            Laid::Round(laps) => {
                let (laps, window) = (laps.clone(), self.window);
                let topology = strip_topology_for(&laps);
                (Reads::Strip { laps, window }, topology)
            }
            Laid::Across(zigzag) => (behind(zigzag), LightTopology::Chain { closed: false }),
        }
    }

    fn along_its_run(&self, room: &RoomSampling) -> Option<Reads> {
        let geometry = room.geometry()?;
        let run = RoomRun::of_light(&geometry.runs, self.id.as_deref(), self.port.as_deref())?;
        let samples = room_aware_samples_at(geometry, &run.places(self.lit, self.said))?;
        let point = |sample: &crate::commands::room_affinity::HueRoomSample| {
            (sample.sample_x, sample.sample_y)
        };
        Some(Reads::Points {
            points: samples.iter().map(point).collect(),
            affinity: samples.iter().map(|sample| sample.affinity).collect(),
            reach: vec![SEGMENT; samples.len()],
            painted: SYNTHETIC_SAMPLE_WINDOW,
        })
    }
}

/// Each LED looks as far round itself as the next one is off, about.
fn behind(zigzag: &Zigzag) -> Reads {
    let point = |at| {
        let (x, y) = zigzag.place(at);
        (2.0 * x - 1.0, 1.0 - 2.0 * y)
    };
    let own = 1.0 / (zigzag.leds as f32).sqrt();
    Reads::Points {
        points: (0..zigzag.leds).map(point).collect(),
        affinity: vec![1.0; zigzag.leds],
        reach: vec![own.clamp(SEGMENT / 5.0, SEGMENT); zigzag.leds],
        painted: SYNTHETIC_SAMPLE_WINDOW,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::commands::hue::hue_config::to_room_geometry;
    use crate::commands::led_calibration::LedCalibrationConfig;
    use crate::commands::led_output::StripWire;
    use crate::commands::shell_state::PersistedShellState;
    use crate::models::strip_tape::StripTape;

    fn reads(placement: serde_json::Value) -> Reads {
        let state = json!({ "shell-state": { "roomMap": {
            "dimensions": { "widthMeters": 4.0, "depthMeters": 5.0, "heightMeters": 2.5 },
            "tvAnchor": { "x": 1.4, "y": 0.0, "width": 1.2, "height": 0.1, "mountHeightMeters": 1.0 },
            "usbStrips": [placement],
        } } });
        let state = PersistedShellState::from_file_json(&state.to_string()).unwrap();
        let geometry = to_room_geometry(state.room_placement_view().as_ref(), None).unwrap();
        let layout: LedCalibrationConfig = serde_json::from_value(json!({
            "counts": { "top": 8, "right": 0, "bottom": 0, "left": 0 }, "bottomMissing": 0,
            "cornerOwnership": "horizontal", "visualPreset": "subtle", "startAnchor": "top-start",
            "direction": "cw", "totalLeds": 8,
        }))
        .unwrap();
        let spec = StripSpec {
            id: Some("ceiling".into()),
            plan: None,
            wire: StripWire::default(),
            correction: Default::default(),
            color_order: None,
            layout: Some(layout.clone()),
        };
        let laid = Laid::of(&layout, StripTape::default());
        let strip = StripInRoom::of(&spec, laid, SampleWindow::Edge, 8);
        strip.reads(Some(&RoomSampling::WithScreen(geometry))).0
    }

    /// Across the ceiling from the right wall to the left: LED 1 has the right of the picture, the last the left,
    /// and those over the screen what is under them.
    #[test]
    fn a_strip_on_the_ceiling_has_the_nearest_part_of_the_picture_at_each_led() {
        let ceiling = json!({ "stripId": "s", "lightId": "ceiling", "ledCount": 8,
            "startX": 4.0, "startY": 2.0, "endX": 0.0, "endY": 2.0, "mountHeightMeters": 2.5 });
        let Reads::Points {
            points, affinity, ..
        } = reads(ceiling)
        else {
            panic!("it is read by its place");
        };
        let across: Vec<i32> = points
            .iter()
            .map(|p| (p.0 * 100.0).round() as i32)
            .collect();
        assert_eq!(across, [100, 100, 100, 42, -42, -100, -100, -100]);
        assert!(points.iter().all(|p| p.1 == 1.0));
        assert!(affinity[3] > affinity[0]);
        // Behind the screen it goes on by its layout.
        let behind = json!({ "stripId": "s", "lightId": "ceiling", "ledCount": 8,
            "startX": 1.4, "startY": 0.05, "endX": 2.6, "endY": 0.05 });
        assert!(matches!(reads(behind), Reads::Strip { .. }));
        let on_its_back = json!({ "stripId": "s", "lightId": "ceiling", "ledCount": 8, "mountHeightMeters": 1.2,
            "startX": 1.4, "startY": 0.05, "endX": 2.6, "endY": 0.05 });
        assert!(matches!(reads(on_its_back), Reads::Strip { .. }));
    }

    /// A connect lays a second strip off the wall and says no density; a hand that moves one writes `null`.
    #[test]
    fn a_strip_only_a_connect_placed_goes_on_by_its_layout() {
        let mut placed = json!({ "stripId": "s", "lightId": "ceiling", "ledCount": 8,
            "startX": 1.0, "startY": 2.0, "endX": 3.0, "endY": 2.0 });
        assert!(matches!(reads(placed.clone()), Reads::Strip { .. }));
        placed["ledsPerMeter"] = serde_json::Value::Null;
        assert!(matches!(reads(placed), Reads::Points { .. }));
    }
}
