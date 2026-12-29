//! One record per strip the runtime has to do with: which ones the running mode writes, which it
//! asked for and did not get, which the last run lit, and whose cached serial sessions it holds.
//! docs/architecture/device-output.md ("Which strips are driven").

use log::{info, warn};

use super::usb_output::{blank_all, ActiveStrip, SolidUsbOutput, UsbOutputPlan};
use crate::commands::led_output::LedOutputBridge;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum StripState {
    /// The running mode writes it.
    Running,
    /// Asked for beside the mode's strip, and did not start. Holds no session.
    Refused,
    /// The last run wrote it: an Off paints it black.
    Ended,
    /// Painted black for the run of others, which hands it back: a port keeps its session warm, a WLED
    /// device is kept black.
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

    fn is_among(&self, outputs: &[UsbOutputPlan]) -> bool {
        let plan = &self.strip.plan;
        outputs.iter().any(|output| output.is_same_output(plan))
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
    /// neither an Off nor a release paints a strip this run did not light. Over Off a strip on
    /// a cable stays in the record: a run that ended by itself or could not be replaced left it lit, and the next
    /// Off or release paints it. A WLED device is dropped by a start: it went back to its own light, and may be
    /// one the app no longer has.
    pub(super) fn begin_apply(&mut self, was_lit: bool, will_light: bool) {
        if was_lit {
            self.settle(StripState::Ended);
        } else if will_light {
            self.0.retain(|record| {
                record.state != StripState::Ended || record.serial_port().is_some()
            });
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

    /// Lets go of every port but those of the run, `keep`. A port that stays, a mode restart on the ports already in
    /// use, is left untouched: that is the DTR invariant `stop_previous` also protects, see
    /// docs/architecture/device-output.md (DTR reset). Only a genuine switch releases a handle, so
    /// an abandoned port can be opened by another app (e.g. the Arduino IDE) instead of staying
    /// locked until LumaSync quits.
    ///
    /// The released ports the outgoing run was lighting are painted black first, all at once, through the
    /// sessions still cached: after the release a black frame would reopen the port, and the reopen resets
    /// the board. Each strip is blanked with its own record, the length and encoding it ran with.
    /// The writes run under the runtime lock and are waited for together, and how long they took is logged
    /// so a slow controller shows up in the log.
    pub(super) fn release_others(&mut self, bridge: &LedOutputBridge, keep: &[UsbOutputPlan]) {
        let released = |record: &StripRecord| record.holds_session() && !record.is_among(keep);
        let leaving: Vec<&StripRecord> = self.0.iter().filter(|one| released(one)).collect();
        if leaving.is_empty() {
            return;
        }
        blank_lit(bridge, &leaving, "release");
        let ports: Vec<&str> = leaving.iter().filter_map(|one| one.serial_port()).collect();
        bridge.disconnect_sessions(&ports);
        self.0.retain(|record| !released(record));
    }

    /// For a run on the strips it names alone, `keep` — a test pattern, a scene, a latency run: paints the
    /// strips beside it black but keeps their sessions, so the Ambilight it hands back to finds them warm,
    /// instead of a reopen that resets each board and waits out its settle.
    ///
    /// The WLED devices among them, which go back to their own light where nobody keeps them black.
    pub(super) fn hold_others(
        &mut self,
        bridge: &LedOutputBridge,
        keep: &[UsbOutputPlan],
    ) -> Vec<ActiveStrip> {
        let handed_over =
            |record: &StripRecord| record.state == StripState::Ended && !record.is_among(keep);
        let leaving: Vec<&StripRecord> = self.0.iter().filter(|one| handed_over(one)).collect();
        blank_lit(bridge, &leaving, "hand-over");
        for record in &mut self.0 {
            if handed_over(record) {
                record.state = StripState::Held;
            }
        }
        let held = self.0.iter().filter(|record| {
            record.state == StripState::Held
                && record.serial_port().is_none()
                && !record.is_among(keep)
        });
        held.map(|record| record.strip.clone()).collect()
    }

    /// The mode's strip did not start, and these beside it had the colour already: black again, their
    /// sessions kept for the strip that is tried next.
    pub(super) fn take_back(&mut self, bridge: &LedOutputBridge, lit: Vec<ActiveStrip>) {
        let run: Vec<StripRecord> = lit
            .into_iter()
            .map(|strip| StripRecord {
                strip,
                mode_strip: false,
                state: StripState::Ended,
                unplugged: false,
                refusal: None,
            })
            .collect();
        blank_lit(bridge, &run.iter().collect::<Vec<_>>(), "a failed start");
        self.0
            .retain(|old| run.iter().all(|new| new.strip.plan != old.strip.plan));
        let ports = run.into_iter().filter(StripRecord::holds_session);
        self.0.extend(ports.map(|record| StripRecord {
            state: StripState::Held,
            ..record
        }));
    }

    /// Its port was opened for a run that has not written it: only the session is there, until the run starts
    /// or the next one lets go of it.
    pub(super) fn opened(&mut self, strip: &ActiveStrip) {
        let known = self.0.iter().any(|record| record.strip.plan == strip.plan);
        let record = StripRecord {
            strip: strip.clone(),
            mode_strip: false,
            state: StripState::Idle,
            unplugged: false,
            refusal: None,
        };
        if !known && record.serial_port().is_some() {
            self.0.push(record);
        }
    }

    /// The strips the last run wrote, for the Off that paints them black; taken, so a second Off
    /// paints nothing.
    pub(super) fn take_ended(&mut self) -> Vec<ActiveStrip> {
        let ended = self.in_state(StripState::Ended).cloned().collect();
        self.settle(StripState::Ended);
        ended
    }

    /// `plan` was painted black outside an apply: only its session is left.
    pub(super) fn painted(&mut self, plan: &UsbOutputPlan) {
        self.0.retain_mut(|record| {
            if record.state != StripState::Ended || !record.strip.plan.is_same_output(plan) {
                return true;
            }
            record.state = StripState::Idle;
            record.serial_port().is_some()
        });
    }

    /// A start broke off midway, so any port that was opened may show a frame that no record tells of.
    pub(super) fn may_all_be_lit(&mut self) {
        for record in &mut self.0 {
            if record.state == StripState::Idle && !record.unplugged {
                record.state = StripState::Ended;
            }
        }
    }

    /// The WLED devices a run on other lights kept black. For when that run is over and has not handed them
    /// back: nobody keeps them black any more.
    pub(super) fn take_held_devices(&mut self) -> Vec<ActiveStrip> {
        let held = |record: &StripRecord| {
            record.state == StripState::Held && record.serial_port().is_none()
        };
        let devices = self.0.extract_if(.., |record| held(record));
        devices.map(|record| record.strip).collect()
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

    /// The strips the running mode writes beside its own.
    pub(super) fn running_beside(&self) -> impl Iterator<Item = &ActiveStrip> {
        self.0
            .iter()
            .filter(|record| !record.mode_strip && record.state == StripState::Running)
            .map(|record| &record.strip)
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

/// Paints those black that the run that just ended lit, all at once and through their cached sessions.
fn blank_lit(bridge: &LedOutputBridge, records: &[&StripRecord], why: &str) {
    let lit: Vec<&StripRecord> = records
        .iter()
        .copied()
        .filter(|record| record.state == StripState::Ended)
        .collect();
    let outputs: Vec<SolidUsbOutput> = lit
        .iter()
        .map(|record| SolidUsbOutput::for_strip(bridge, &record.strip))
        .collect();
    let started = std::time::Instant::now();
    for (record, sent) in lit.iter().zip(blank_all(&outputs)) {
        let strip = &record.strip;
        match sent {
            Ok(()) => info!(
                "[strip-records] {:?} blanked on {why} in {}ms led_count={}",
                strip.plan,
                started.elapsed().as_millis(),
                strip.led_count
            ),
            Err(failure) => warn!(
                "[strip-records] {:?} kept its last frame: {}",
                strip.plan, failure.reason
            ),
        }
    }
}
