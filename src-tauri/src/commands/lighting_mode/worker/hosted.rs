//! Lights with a thread of their own (`crate::lights::host`), beside the strips: each is a stage of the
//! pipeline, on a beat of its own, and its colours go into its slot. Whether it is there, hangs or
//! comes back is its thread's business; nothing here waits for it.
//! docs/architecture/light-host.md, "What the worker gives a light".

use std::sync::Arc;
use std::time::{Duration, Instant};

use lights::shape::Shape;
use log::info;

use sides::{cut, fitted};

use super::strips::{is_painted, rounding_for};
use super::{OutputStep, WorkerLoop, WorkerPacing};
use crate::commands::ambilight_capture::LatestFrame;
use crate::commands::ambilight_scene::LightTopology;
use crate::commands::led_calibration::{LedCalibrationConfig, LedSegment};
use crate::commands::led_laps::{laps_of, Lap};
use crate::commands::led_output::correction::oklab::Oklab;
use crate::commands::lighting_mode::frame_pipeline::{strip_topology_for, Reads, StageConfig};
use crate::commands::lighting_mode::light_area::placed_areas;
use crate::commands::lighting_mode::sampling::soft::{BULB, SEGMENT};
use crate::commands::lighting_mode::sampling::{sample_window_for, PAINTED_WINDOW};
use crate::commands::runtime_quality::SendBeat;
use crate::lights::host::{Drawn, Facts, Hosted};
use crate::models::room_map::RoomSampling;
use crate::models::strip_tape::StripTape;

mod sides;

/// Where a light is, for what it reads of the picture.
#[cfg_attr(not(test), allow(dead_code))]
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Area {
    /// Round the screen, LED by LED.
    Strip(LedCalibrationConfig),
    /// A run along some sides of the screen. Never the LEDs it comes to: a light can say another count
    /// each time it is opened, and `stage_of` cuts it anew.
    Sides(Vec<PlaceSide>),
    /// Nobody has said: one colour in all of it, the picture's.
    All,
    /// Over a part of the screen, from -1 at its left and bottom edge to 1 at its right and top one.
    Screen {
        left: f32,
        bottom: f32,
        right: f32,
        top: f32,
    },
}

impl Area {
    /// The LEDs of a light here that says `zones`, for a picture that is drawn LED by LED. `None`: it lies
    /// along no side, or has not said.
    pub(crate) fn layout(&self, zones: Option<usize>) -> Option<LedCalibrationConfig> {
        let zones = zones.and_then(|zones| u16::try_from(zones).ok());
        match self {
            Self::Strip(layout) => {
                Some(zones.map_or_else(|| layout.clone(), |zones| fitted(layout, zones)))
            }
            Self::Sides(sides) => zones.map(|zones| sides::laid_out(sides, zones)),
            Self::All | Self::Screen { .. } => None,
        }
    }
}

/// A side of the screen a light lies along, clockwise as seen from the front.
#[cfg_attr(not(test), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct PlaceSide {
    pub side: LedSegment,
    /// It runs the other way.
    pub turned: bool,
}

#[derive(Clone)]
pub(crate) struct HostedSpec {
    /// The light's own, by which the room has its place.
    pub id: String,
    pub light: Arc<Hosted>,
    /// The number its slot knows this worker's pictures by.
    pub source: u64,
    pub area: Area,
}

/// Its turn has come, ahead of its beat for a new picture.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Served {
    ahead: bool,
}

/// When a light's slot is given its colours: as `StripPace`, from what the light said of itself.
struct HostedPace {
    beat: SendBeat,
    interval: Duration,
    /// How soon after the last colours a new picture may go.
    closest: Option<Duration>,
    given_at: Option<Instant>,
    is_fresh: bool,
    /// It has the colours it rests on. Once is enough: a slot loses nothing, and the light's thread
    /// repeats and refreshes them.
    is_quiet: bool,
}

impl HostedPace {
    fn of(facts: &Facts) -> Self {
        Self {
            beat: SendBeat::default(),
            interval: facts.pace.gap,
            closest: facts.pace.closest,
            given_at: None,
            is_fresh: false,
            is_quiet: false,
        }
    }

    /// `None`: there is nothing it has not been told.
    fn due(&self, now: Instant) -> Option<Instant> {
        if self.is_quiet {
            return None;
        }
        let beat = self.beat.due(now);
        Some(match (self.is_fresh, self.closest, self.given_at) {
            (true, Some(closest), Some(at)) => beat.min(at + closest),
            _ => beat,
        })
    }

    /// `rests`: it has arrived at its colours.
    fn serve(&mut self, now: Instant, rests: bool) -> Option<Served> {
        self.is_quiet &= rests;
        if self.due(now).is_none_or(|due| now < due) {
            return None;
        }
        let on_beat = self.beat.take(now, self.interval, self.interval / 2);
        if !on_beat {
            self.beat.restart(now, self.interval);
        }
        self.is_fresh = false;
        self.is_quiet = rests;
        self.given_at = Some(now);
        Some(Served { ahead: !on_beat })
    }
}

/// One light as it is now.
struct Open {
    pace: HostedPace,
    neighbours: bool,
    /// [`Facts::order`].
    order: [usize; 3],
    /// The picture jumped since the light was last given one. Its turn may come steps later.
    jumped: bool,
}

pub(super) struct HostedOutput {
    /// The pipeline stage it is given.
    stage: usize,
    spec: HostedSpec,
    /// The number of the facts it was placed by; `None` before the first look.
    seen: Option<u64>,
    /// The number of the room it was placed by.
    room_seen: Option<u64>,
    /// Those it has now; 0 while it is not there.
    zones: usize,
    /// `None` while the light is not there: it reads nothing then and costs nothing.
    open: Option<Open>,
    /// It came after the frame on hand was analysed, and a still screen brings no other for it.
    is_new: bool,
    picture: Drawn,
}

/// The places on the screen of a light's zones.
fn points_of(shape: &Shape, [left, bottom, right, top]: [f32; 4]) -> Vec<(f32, f32)> {
    let across = |share: f32| left + (right - left) * share;
    let up = |share: f32| bottom + (top - bottom) * share;
    match shape {
        Shape::Point => vec![(across(0.5), up(0.5))],
        Shape::Chain { zones } => {
            let lies = (right - left).abs() >= (top - bottom).abs();
            let share = |zone: u16| (f32::from(zone) + 0.5) / f32::from(*zones);
            (0..*zones)
                .map(|zone| {
                    if lies {
                        (across(share(zone)), up(0.5))
                    } else {
                        (across(0.5), up(share(zone)))
                    }
                })
                .collect()
        }
        Shape::Surface { cells } => {
            let span = |at: fn(&lights::shape::Cell) -> f32| {
                let ends = |(low, high): (f32, f32), cell| {
                    let half = cell_half(cell);
                    (low.min(at(cell) - half), high.max(at(cell) + half))
                };
                cells.iter().fold((f32::MAX, f32::MIN), ends)
            };
            let ((x0, x1), (y0, y1)) = (span(|cell| cell.x), span(|cell| cell.y));
            cells
                .iter()
                .map(|cell| {
                    (
                        across((cell.x - x0) / (x1 - x0)),
                        up((cell.y - y0) / (y1 - y0)),
                    )
                })
                .collect()
        }
    }
}

fn cell_half(cell: &lights::shape::Cell) -> f32 {
    cell.size / 2.0
}

/// What a light reads where the room has it: each zone what a Hue lamp there would. `None`: it has no place there that
/// says so, or it is the strip behind the screen, laid out round it.
fn placed_reads(spec: &HostedSpec, facts: &Facts, room: Option<&RoomSampling>) -> Option<Reads> {
    let room = room?;
    let place = room.place_of(&spec.id)?;
    if place.is_backlight && matches!(spec.area, Area::Strip(_) | Area::Sides(_)) {
        return None;
    }
    let areas = placed_areas(&place.stands, &facts.shape, room.sampled_by())?;
    Some(Reads::Points {
        points: areas.iter().map(|area| area.point).collect(),
        affinity: areas.iter().map(|area| area.affinity).collect(),
        reach: areas.iter().map(|area| area.reach).collect(),
        painted: PAINTED_WINDOW,
    })
}

/// What the light's stage reads. `None`: the light is not there.
fn stage_of(
    spec: &HostedSpec,
    facts: Option<&Facts>,
    room: Option<&RoomSampling>,
    synthetic: bool,
) -> StageConfig {
    let nothing = Reads::Points {
        points: Vec::new(),
        affinity: Vec::new(),
        reach: Vec::new(),
        painted: PAINTED_WINDOW,
    };
    let Some(facts) = facts else {
        return StageConfig {
            reads: nothing,
            topology: LightTopology::Apart,
            send_interval: Duration::ZERO,
            in_room: None,
        };
    };
    let send_interval = facts.pace.gap;
    let zones = u16::try_from(facts.shape.zones()).unwrap_or(u16::MAX);
    let along_the_edges = |laps, topology| StageConfig {
        reads: Reads::Strip {
            laps,
            window: sample_window_for(synthetic, true, true),
        },
        topology,
        send_interval,
        in_room: None,
    };
    if let Some(reads) = placed_reads(spec, facts, room) {
        return StageConfig {
            reads,
            // As Hue's: what they look at overlaps already.
            topology: LightTopology::Apart,
            send_interval,
            in_room: None,
        };
    }
    match &spec.area {
        Area::All => {
            let zones = facts.shape.zones();
            StageConfig {
                reads: Reads::Points {
                    points: vec![(0.0, 0.0); zones],
                    affinity: vec![1.0; zones],
                    reach: vec![BULB; zones],
                    painted: PAINTED_WINDOW,
                },
                topology: LightTopology::Apart,
                send_interval,
                in_room: None,
            }
        }
        Area::Strip(layout) => {
            let layout = fitted(layout, zones);
            let laps = laps_of(&layout, StripTape::default());
            let topology = strip_topology_for(&laps);
            along_the_edges(laps, topology)
        }
        Area::Sides(sides) => {
            let (sequence, shape, topology) = cut(sides, zones);
            along_the_edges(vec![Lap::of(sequence, shape)], topology)
        }
        Area::Screen {
            left,
            bottom,
            right,
            top,
        } => {
            let points = points_of(&facts.shape, [*left, *bottom, *right, *top]);
            // A lamp by itself judges its side; the zones of a wall share what lies behind it.
            let widest = (right - left).abs().max((top - bottom).abs()) / 2.0;
            let own = widest / (points.len() as f32).sqrt();
            let reach = if points.len() == 1 {
                BULB
            } else {
                own.clamp(SEGMENT / 5.0, SEGMENT)
            };
            StageConfig {
                topology: LightTopology::at(points.clone()),
                reads: Reads::Points {
                    affinity: vec![1.0; points.len()],
                    reach: vec![reach; points.len()],
                    points,
                    painted: PAINTED_WINDOW,
                },
                send_interval,
                in_room: None,
            }
        }
    }
}

/// The colour that the order of a light makes `on_the_wire` of.
fn before_its_order(on_the_wire: [f32; 3], order: [usize; 3]) -> [f32; 3] {
    let mut light = [0.0; 3];
    for (slot, channel) in order.into_iter().enumerate() {
        light[channel] = on_the_wire[slot];
    }
    light
}

/// The lights the worker is to give its colours, behind the `strips` stages of `stages`.
pub(super) fn beside(
    stages: &mut Vec<StageConfig>,
    pacing: &mut WorkerPacing,
    waits_on: Option<&Arc<LatestFrame>>,
) -> Vec<HostedOutput> {
    let specs = std::mem::take(&mut pacing.hosted);
    if pacing.latency.is_some() && !specs.is_empty() {
        info!(
            "[ambilight-worker] the delay is not measured on {} light(s) with a thread of their own; \
             they are left out of the scene",
            specs.len()
        );
        return Vec::new();
    }
    let hosted = specs.into_iter().map(|spec| {
        spec.light.wakes(waits_on);
        stages.push(stage_of(&spec, None, None, false));
        HostedOutput {
            stage: stages.len() - 1,
            spec,
            seen: None,
            room_seen: None,
            zones: 0,
            open: None,
            is_new: false,
            picture: Drawn::default(),
        }
    });
    hosted.collect()
}

impl WorkerLoop {
    /// Lights that came, went, are not what they were, or stand elsewhere in the room.
    pub(super) fn follow_hosted(&mut self) {
        if self.hosted.is_empty() {
            return;
        }
        let room = self.pipeline.room();
        let room_is_new = self
            .hosted
            .iter()
            .any(|output| output.room_seen != Some(room.generation()));
        let is_new = |output: &HostedOutput| output.seen != Some(output.spec.light.generation());
        if !room_is_new && !self.hosted.iter().any(is_new) {
            return;
        }
        let (room_seen, room) = room.snapshot();
        let synthetic = self.pacing.synthetic;
        for output in &mut self.hosted {
            // Before the facts, so that ones which change meanwhile are looked at again.
            let generation = output.spec.light.generation();
            let has_moved = output.room_seen.replace(room_seen) != Some(room_seen);
            if output.seen == Some(generation) {
                if has_moved && output.open.is_some() {
                    let facts = output.spec.light.facts();
                    let stage = stage_of(&output.spec, facts.as_deref(), room.as_ref(), synthetic);
                    self.pipeline.place(output.stage, stage);
                    // A still screen brings no new frame to carry it.
                    self.reanalyze = true;
                }
                continue;
            }
            output.seen = Some(generation);
            let facts = output.spec.light.facts();
            info!(
                "[ambilight-worker] light of stage {} — zones={:?}",
                output.stage,
                facts.as_ref().map(|facts| facts.shape.zones())
            );
            output.zones = facts.as_ref().map_or(0, |facts| facts.shape.zones());
            let stage = stage_of(&output.spec, facts.as_deref(), room.as_ref(), synthetic);
            self.pipeline.replace(output.stage, stage);
            output.open = facts.as_deref().map(|facts| Open {
                pace: HostedPace::of(facts),
                neighbours: facts.shape.zones() > 1,
                order: facts.order,
                jumped: false,
            });
            output.is_new = output.open.is_some();
        }
        let there = self.hosted.iter().filter(|output| output.zones > 0);
        self.room_cut.lights = there
            .map(|output| (output.spec.id.clone(), output.zones))
            .collect();
    }

    /// The colours of each light that is there, by its id, as many as `room_cut` says.
    pub(super) fn hosted_colours(&self) -> impl Iterator<Item = (&str, usize, &[Oklab])> {
        let there = self.hosted.iter().filter(|output| output.zones > 0);
        there.map(|output| {
            let colours = self.pipeline.strip(output.stage);
            (output.spec.id.as_str(), output.zones, colours)
        })
    }

    /// Reads the frame on hand for the lights that came since it was analysed, and for them alone: a
    /// light that comes and goes must not have the strips and Hue sent anything for it. `analysed`: it
    /// was just done for all of them. `true` when there was such a light.
    pub(super) fn read_for_new_hosted(&mut self, analysed: bool) -> bool {
        let Some(frame) = &self.last_frame else {
            return false;
        };
        let mut any = false;
        for output in &mut self.hosted {
            if std::mem::take(&mut output.is_new) && !analysed {
                self.pipeline.read_for(output.stage, frame);
                any = true;
            }
        }
        any
    }

    pub(super) fn stir_hosted(&mut self) {
        for open in self.hosted.iter_mut().filter_map(|on| on.open.as_mut()) {
            open.pace.is_quiet = false;
        }
    }

    pub(super) fn note_new_picture_for_hosted(&mut self) {
        for open in self.hosted.iter_mut().filter_map(|on| on.open.as_mut()) {
            open.pace.is_fresh = true;
        }
    }

    /// When the first of them is due. `None`: none is there.
    pub(super) fn hosted_due(&self, now: Instant) -> Option<Instant> {
        let open = self.hosted.iter().filter_map(|on| on.open.as_ref());
        open.filter_map(|open| open.pace.due(now)).min()
    }

    /// The colours of every light whose turn it is, into its slot.
    pub(super) fn give_hosted(&mut self, step: &OutputStep) {
        if self.hosted.is_empty() {
            return;
        }
        let now = self.time.now();
        let is_cut = step.capture_ms.is_some() && self.pipeline.is_cut();
        let probes = self.pacing.probes_a_channel();
        let mut given = false;
        for output in &mut self.hosted {
            let Some(open) = &mut output.open else {
                continue;
            };
            open.jumped |= is_cut;
            let rests = !self.pacing.synthetic && self.pipeline.rests_at(output.stage);
            let Some(Served { ahead }) = open.pace.serve(now, rests) else {
                continue;
            };
            let colours = self.pipeline.strip(output.stage);
            if colours.is_empty() {
                continue;
            }
            let picture = &mut output.picture;
            picture.light.clear();
            let corrected = colours.iter().map(|&colour| self.pipeline.correct(colour));
            picture.light.extend(corrected);
            if probes {
                for light in &mut picture.light {
                    *light = before_its_order(*light, open.order);
                }
            }
            picture.level = step.brightness;
            picture.rounding = rounding_for(&self.pacing, open.neighbours);
            picture.cut = std::mem::take(&mut open.jumped) || is_painted(&self.pacing);
            picture.ahead = ahead;
            if output.spec.light.slot.put(output.spec.source, picture) {
                given = true;
            } else {
                // Not wanted lit by now, or not by this worker. It is told again if it is.
                open.pace.is_quiet = false;
            }
        }
        let is_alone = self.outputs.is_empty() && self.hue_output.is_none();
        if given && is_alone && step.capture_ms.is_some() {
            self.record_sent(None);
        }
    }
}
