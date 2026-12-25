//! One record per strip the runtime has to do with: which ones the running mode writes, which it
//! asked for and did not get, which the last run lit, and whose cached serial sessions it holds.
//! docs/architecture/device-output.md ("Which strips are driven").

use log::{info, warn};

use super::usb_output::{ActiveStrip, SolidUsbOutput, UsbOutputPlan};
use crate::commands::led_output::LedOutputBridge;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum StripState {
    /// The running mode writes it.
    Running,
    /// Asked for beside the mode's strip, and did not start. Holds no session.
    Refused,
    /// The last run wrote it: an Off paints it black.
    Ended,
    /// Painted black, its session kept warm for the run that takes it back.
    Held,
    /// Only its cached session is left.
    Idle,
}

#[derive(Clone, Debug)]
struct StripRecord {
    strip: ActiveStrip,
    /// The strip the mode itself is for, rather than one driven beside it.
    mode_strip: bool,
    state: StripState,
    /// Its port went away under the run: a black frame would open whatever is on it by then.
    unplugged: bool,
    /// Why a refused one did not start.
    refusal: Option<String>,
}

impl StripRecord {
    fn serial_port(&self) -> Option<&str> {
        match &self.strip.plan {
            UsbOutputPlan::Serial(port) => Some(port),
            UsbOutputPlan::Wled(_) => None,
        }
    }

    /// Its cached serial session is the runtime's to keep or drop.
    fn holds_session(&self) -> bool {
        self.state != StripState::Refused && self.serial_port().is_some()
    }
}

/// At most one record per output, the running mode's strip first and the ones beside it in the
/// order they were asked for.
#[derive(Clone, Debug, Default)]
pub(super) struct StripRecords(Vec<StripRecord>);

impl StripRecords {
    /// An apply is about to stop what runs and start the next mode, or none. What ran becomes the
    /// last run, for the Off that may follow; what an earlier run left is only its session, so
    /// neither an Off nor a release paints a strip this run did not light. An Off after an Off
    /// moves nothing and keeps the record.
    pub(super) fn begin_apply(&mut self, was_lit: bool, will_light: bool) {
        if was_lit || will_light {
            self.settle(StripState::Ended);
        }
        self.0.retain(|record| record.state != StripState::Refused);
        for record in &mut self.0 {
            if record.state == StripState::Running {
                record.state = if record.unplugged {
                    StripState::Idle
                } else {
                    StripState::Ended
                };
            }
        }
    }

    /// What the new run writes: the mode's own strip, and each strip asked for beside it with
    /// whether it started. Runs after `release_others` or `hold_others`, which need the records
    /// this replaces.
    pub(super) fn started(&mut self, mode_strip: Option<ActiveStrip>, beside: Vec<Beside>) {
        let mut run: Vec<StripRecord> = mode_strip
            .into_iter()
            .map(|strip| StripRecord {
                strip,
                mode_strip: true,
                state: StripState::Running,
                unplugged: false,
                refusal: None,
            })
            .collect();
        run.extend(beside.into_iter().map(|beside| StripRecord {
            strip: beside.strip,
            mode_strip: false,
            state: if beside.refusal.is_none() {
                StripState::Running
            } else {
                StripState::Refused
            },
            unplugged: false,
            refusal: beside.refusal,
        }));
        self.0
            .retain(|old| run.iter().all(|new| new.strip.plan != old.strip.plan));
        run.append(&mut self.0);
        self.0 = run;
    }

    /// Lets go of every port but `keep`. A port that stays, a mode restart on the ports already in
    /// use, is left untouched: that is the DTR invariant `stop_previous` also protects, see
    /// docs/architecture/device-output.md (DTR reset). Only a genuine switch releases a handle, so
    /// an abandoned port can be opened by another app (e.g. the Arduino IDE) instead of staying
    /// locked until LumaSync quits.
    ///
    /// A released port the outgoing run was lighting is painted black first, through the session
    /// still cached: after the release a black frame would reopen the port, and the reopen resets
    /// the board. Each strip is blanked with its own record, the length and encoding it ran with.
    /// The writes run under the runtime lock, each bounded by the serial write timeout, and each
    /// duration is logged so a slow controller shows up in the log.
    pub(super) fn release_others(&mut self, bridge: &LedOutputBridge, keep: &[String]) {
        self.0.retain(|record| {
            let Some(port) = record.serial_port().filter(|_| record.holds_session()) else {
                return true;
            };
            if keep.iter().any(|kept| kept == port) {
                return true;
            }
            blank_if_lit(bridge, record, "release");
            bridge.disconnect_session(port);
            false
        });
    }

    /// For a run on the mode's strip alone by its kind — an effect, a test pattern, a scene, a
    /// latency run: paints the strips beside it black but keeps their sessions, so the Ambilight it
    /// hands back to finds them warm, instead of a reopen that resets each board and waits out its
    /// settle.
    pub(super) fn hold_others(&mut self, bridge: &LedOutputBridge, keep: &[String]) {
        for record in &mut self.0 {
            let kept = record
                .serial_port()
                .is_some_and(|port| keep.iter().any(|kept| kept == port));
            if record.state == StripState::Ended && record.serial_port().is_some() && !kept {
                blank_if_lit(bridge, record, "hand-over");
                record.state = StripState::Held;
            }
        }
    }

    /// The strips the last run wrote, for the Off that paints them black; taken, so a second Off
    /// paints nothing.
    pub(super) fn take_ended(&mut self) -> Vec<ActiveStrip> {
        let ended = self.in_state(StripState::Ended).cloned().collect();
        self.settle(StripState::Ended);
        ended
    }

    /// `port`'s session is being dropped, so nothing but the run that still writes it has a reason
    /// to remember it, and that one no longer paints it.
    pub(super) fn forget(&mut self, port: &str) {
        self.0.retain_mut(|record| {
            if record.serial_port() != Some(port) {
                return true;
            }
            record.unplugged = true;
            record.state == StripState::Running
        });
    }

    /// The strip on `plan` came back: the run that asked for it and did not get it no longer counts
    /// as having asked, so the next apply tries it again, and one that still writes it paints it.
    /// True for a strip that went under a run which still writes it: its controller started again
    /// without a frame.
    pub(super) fn came_back(&mut self, plan: &UsbOutputPlan) -> bool {
        let mut went_under_the_run = false;
        self.0.retain_mut(|record| {
            if &record.strip.plan != plan {
                return true;
            }
            went_under_the_run |= record.unplugged && record.state == StripState::Running;
            record.unplugged = false;
            record.state != StripState::Refused
        });
        went_under_the_run
    }

    /// The output the running mode writes the "usb" channel to, `None` when it writes none.
    pub(super) fn mode_plan(&self) -> Option<&UsbOutputPlan> {
        self.0
            .iter()
            .find(|record| record.mode_strip && record.state == StripState::Running)
            .map(|record| &record.strip.plan)
    }

    /// Every strip the running mode writes, the mode's strip first: what started, not what was
    /// asked for.
    pub(super) fn running(&self) -> impl Iterator<Item = &ActiveStrip> {
        self.in_state(StripState::Running)
    }

    /// The strips the running mode asked for beside its own, started or not: a retune keeps the run
    /// only when the next apply would ask for the same, in the same order.
    pub(super) fn asked_beside(&self) -> impl Iterator<Item = &ActiveStrip> {
        self.0
            .iter()
            .filter(|record| {
                !record.mode_strip
                    && matches!(record.state, StripState::Running | StripState::Refused)
            })
            .map(|record| &record.strip)
    }

    /// The strips asked for beside the mode's that did not start, each with why.
    pub(super) fn refused(&self) -> impl Iterator<Item = (&UsbOutputPlan, &str)> {
        self.0.iter().filter_map(|record| {
            let refusal = record.refusal.as_deref()?;
            (record.state == StripState::Refused).then_some((&record.strip.plan, refusal))
        })
    }

    /// The serial ports whose cached sessions the runtime holds, the mode's strip first.
    pub(super) fn held_ports(&self) -> Vec<&str> {
        self.0
            .iter()
            .filter(|record| record.holds_session())
            .filter_map(StripRecord::serial_port)
            .collect()
    }

    /// The strip on `plan` as the runtime last wrote it.
    pub(super) fn written(&self, plan: &UsbOutputPlan) -> Option<&ActiveStrip> {
        self.0
            .iter()
            .find(|record| record.state != StripState::Refused && &record.strip.plan == plan)
            .map(|record| &record.strip)
    }

    pub(super) fn in_state(&self, state: StripState) -> impl Iterator<Item = &ActiveStrip> {
        self.0
            .iter()
            .filter(move |record| record.state == state)
            .map(|record| &record.strip)
    }

    /// Leaves only the cached session of each record in `state`; a WLED strip has none.
    fn settle(&mut self, state: StripState) {
        self.0.retain_mut(|record| {
            if record.state != state {
                return true;
            }
            record.state = StripState::Idle;
            record.serial_port().is_some()
        });
    }
}

/// A strip a run asked for beside the mode's own.
pub(super) struct Beside {
    pub(super) strip: ActiveStrip,
    /// Why it did not start; `None` for one that did.
    pub(super) refusal: Option<String>,
}

/// Paints the strip black through its cached session when the run that just ended lit it.
fn blank_if_lit(bridge: &LedOutputBridge, record: &StripRecord, why: &str) {
    if record.state != StripState::Ended {
        return;
    }
    let output = SolidUsbOutput::for_strip(bridge, &record.strip);
    let started = std::time::Instant::now();
    let plan = &record.strip.plan;
    match output.blank() {
        Ok(()) => info!(
            "[strip-records] {plan:?} blanked on {why} in {}ms led_count={}",
            started.elapsed().as_millis(),
            output.led_count
        ),
        Err(reason) => warn!("[strip-records] {plan:?} kept its last frame: {reason}"),
    }
}

#[cfg(test)]
impl StripRecords {
    pub(super) fn of(records: Vec<(ActiveStrip, StripState)>) -> Self {
        Self(
            records
                .into_iter()
                .enumerate()
                .map(|(index, (strip, state))| StripRecord {
                    strip,
                    mode_strip: index == 0,
                    state,
                    unplugged: false,
                    refusal: None,
                })
                .collect(),
        )
    }
}

#[cfg(test)]
#[path = "strip_records_tests.rs"]
mod tests;
