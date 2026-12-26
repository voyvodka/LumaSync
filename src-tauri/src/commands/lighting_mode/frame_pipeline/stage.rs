//! One light's share of the pipeline, whatever the light is: a strip round the screen, the channels of
//! a Hue area, a bulb, a wall of panels. In here only what it reads of the picture tells them apart. The
//! pipeline knows Hue's by its place, the last: it corrects that one itself, holds it to an effect's floor
//! and smooths it under an effect.

use std::time::Duration;

use super::super::sampling::{
    read_strip, FrameSampler, HueSampleTable, SampleWindow, PAINTED_WINDOW,
};
use super::super::smoothing::{Pace, TimeSmoother};
use crate::commands::ambilight_capture::{BlackBorderInsets, CapturedFrame};
use crate::commands::ambilight_scene::{LightSetState, LightTopology, SceneAnalyzer};
use crate::commands::led_calibration::LedSegment;
use crate::commands::led_laps::Lap;
use crate::commands::lighting_mode::strip_in_room::StripInRoom;
use crate::models::room_map::RoomSampling;

/// What each zone of a light shows of the picture.
#[derive(Clone, Debug, PartialEq)]
pub(in super::super) enum Reads {
    /// What is beside each LED of a strip round the screen.
    Strip {
        /// Its times round, in the order its LEDs are in.
        laps: Vec<Lap>,
        window: SampleWindow,
    },
    /// The picture round a place of its own for each zone, the near part counting most.
    Points {
        /// From -1 at the left and at the bottom edge to 1 at the right and at the top one.
        points: Vec<(f32, f32)>,
        /// What the scene stage takes of the whole picture for each: 1 for one beside the screen.
        affinity: Vec<f32>,
        /// How far each looks round there, as a share of the picture's width.
        reach: Vec<f32>,
        /// How much of a picture painted for the lights each takes instead, each way.
        painted: f32,
    },
}

/// What one light reads and how its zones lie to each other.
pub(in super::super) struct StageConfig {
    pub reads: Reads,
    pub topology: LightTopology,
    /// Between two sends of its output; zero for one nothing is sent to, or that glides by itself.
    pub send_interval: Duration,
    /// A strip that shows what is captured: where it runs in the room decides what it reads.
    pub in_room: Option<StripInRoom>,
}

impl From<HueSampleTable> for StageConfig {
    fn from(table: HueSampleTable) -> Self {
        Self {
            reads: Reads::Points {
                points: table.sample_points,
                affinity: table.affinity,
                reach: table.reach,
                painted: PAINTED_WINDOW,
            },
            // What they look at overlaps already, and mixed once more they would be one grey.
            topology: LightTopology::Apart,
            send_interval: Duration::ZERO,
            in_room: None,
        }
    }
}

/// The scene stage's frame-wide view is shared, but each light keeps its own adaptive state: a strip's
/// spread and lean are its lights', not the room's.
pub(super) struct Stage {
    pub(super) reads: Reads,
    topology: LightTopology,
    pub(super) send_interval: Duration,
    in_room: Option<StripInRoom>,
    pub(super) scene_state: LightSetState,
    pub(super) smoother: TimeSmoother,
    /// A strip's samples of the newest frame, taken by `read` while the worker still
    /// held the frame source. Light, 0 to 1, never rounded.
    fresh: Vec<[f32; 3]>,
    /// Those of the frame analysed last, as they were taken.
    sampled: Vec<[f32; 3]>,
    /// What the scene stage made of them: the smoother's target.
    pub(super) related: Vec<[f32; 3]>,
}

impl Stage {
    pub(super) fn new(config: StageConfig) -> Self {
        Self {
            reads: config.reads,
            topology: config.topology,
            send_interval: config.send_interval,
            in_room: config.in_room,
            scene_state: LightSetState::default(),
            smoother: TimeSmoother::leading(config.send_interval),
            fresh: Vec::new(),
            sampled: Vec::new(),
            related: Vec::new(),
        }
    }

    /// Its zones are elsewhere, or are others: what was read at the old places is for none of them.
    /// They glide on from what they show.
    pub(super) fn place(&mut self, config: StageConfig) {
        self.reads = config.reads;
        self.topology = config.topology;
        self.sampled.clear();
    }

    pub(super) fn is_in_room(&self) -> bool {
        self.in_room.is_some()
    }

    /// The strip was moved in the room, or away from the screen or back behind it.
    pub(super) fn place_in(&mut self, room: Option<&RoomSampling>) {
        let Some(strip) = &self.in_room else {
            return;
        };
        let (reads, topology) = strip.reads(room);
        if reads != self.reads {
            (self.reads, self.topology) = (reads, topology);
            self.sampled.clear();
        }
    }

    pub(super) fn has_points(&self) -> bool {
        matches!(&self.reads, Reads::Points { points, .. } if !points.is_empty())
    }

    pub(super) fn reads_edge(&self, segment: LedSegment) -> bool {
        matches!(&self.reads, Reads::Strip { laps, window: SampleWindow::Edge }
            if laps.iter().any(|lap| lap.shape.pitches(segment) > 0))
    }

    /// A strip's lights of `frame`, for the next `take`.
    pub(super) fn read(
        &mut self,
        sampler: &mut FrameSampler,
        frame: &CapturedFrame,
        insets: &BlackBorderInsets,
    ) {
        if let Reads::Strip { laps, window } = &self.reads {
            read_strip(sampler, frame, laps, *window, insets, &mut self.fresh);
        }
    }

    /// The lights of `frame`, which `sampler` read last, become the stage's: a strip's from `read`, those at
    /// points now.
    pub(super) fn take(&mut self, sampler: &FrameSampler, frame: &CapturedFrame) {
        match &self.reads {
            Reads::Strip { .. } => std::mem::swap(&mut self.sampled, &mut self.fresh),
            Reads::Points {
                points,
                reach,
                painted,
                ..
            } => sampler.lamps(frame, points, reach, *painted, &mut self.sampled),
        }
    }

    /// Every zone's target from what was sampled last, and what `scene` makes of it now.
    pub(super) fn relate(&mut self, scene: Option<&mut SceneAnalyzer>) {
        self.related.clone_from(&self.sampled);
        let Some(scene) = scene else {
            return;
        };
        let affinity = match &self.reads {
            Reads::Strip { .. } => &[][..],
            Reads::Points { affinity, .. } => affinity,
        };
        let (lights, state) = (&mut self.related, &mut self.scene_state);
        scene.process(lights, &self.topology, affinity, state);
    }
}

/// Sends a stage's zones to `lights`. Without any there is nothing to say: Hue between two streams
/// stays where it was.
pub(super) fn aim(
    smoother: &mut TimeSmoother,
    lights: &[[f32; 3]],
    send_interval: Duration,
    (pace, hurry, since): (Pace, f32, Duration),
) {
    if !lights.is_empty() {
        smoother.aim(lights, pace.for_sends_every(send_interval), hurry, since);
    }
}
