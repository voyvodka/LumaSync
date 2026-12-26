//! The launch restore parking for the bridge while the health monitor hears from it.

use std::hint::spin_loop;
use std::sync::atomic::{AtomicUsize, Ordering};

use tauri::Manager;

use super::super::snapshot::HueLeftOutReason;
use super::super::{LightingModeKind, LightingRuntimeState};
use super::{BootRetryPlan, OutputsState, Parked};

/// For the tests beside this module.
impl OutputsState {
    /// The launch restore still waits for the bridge. Nothing but the end of that wait can start Hue.
    pub(crate) fn launch_waits_for_the_bridge(&self) -> bool {
        self.boot_hue_parked()
    }

    /// Saves so far that ask for a refresh of the running mode.
    pub(crate) fn refreshes_asked_for(&self) -> u64 {
        self.settings_generation.load(Ordering::SeqCst)
    }

    /// The edit of what was saved has not settled yet, so nobody has read it.
    pub(crate) fn has_settings_to_read(&self) -> bool {
        self.settings_beyond_strips.load(Ordering::SeqCst)
            || self.other_strips_changed.load(Ordering::SeqCst)
            || self.light_rows_changed.load(Ordering::SeqCst)
    }
}

impl super::LightingIntent {
    pub(crate) fn owes_off_for_tests(&self) -> bool {
        self.owes_off()
    }
}

/// The time a launch gives a silent bridge is over, now and not on a clock.
pub(crate) async fn give_up_on_the_bridge<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let outputs = &app.state::<LightingRuntimeState>().outputs;
    let newest = outputs.boot_hue_park_generation.load(Ordering::SeqCst);
    super::lapse_boot_hue_park(app, newest).await;
}

/// The bridge answers once at a launch. An answer that landed while the restore was parking found no
/// plan and was not told again, so Hue stayed dark for the session.
#[test]
fn an_answer_that_lands_while_the_restore_parks_is_not_lost() {
    let plan = BootRetryPlan::Resume {
        kind: LightingModeKind::Solid,
        left_out: HueLeftOutReason::Unreachable,
        since: 0,
    };
    const ROUNDS: usize = 20_000;
    // Spun rather than slept on, with each side late in turn: the gap is some nanoseconds wide.
    let arrived = [AtomicUsize::new(0), AtomicUsize::new(0)];
    let together = |side: usize, round: usize, late: usize| {
        arrived[side].store(round + 1, Ordering::SeqCst);
        let mut spins = 0;
        while arrived[1 - side].load(Ordering::SeqCst) <= round {
            spin_loop();
            spins += 1;
            // On one busy core the other side cannot come while this one spins out its turn.
            if spins > 10_000 {
                std::thread::yield_now();
            }
        }
        (0..late).for_each(|_| spin_loop());
    };
    let rounds: Vec<_> = (0..ROUNDS).map(|_| OutputsState::default()).collect();
    let (parked, answered) = std::thread::scope(|threads| {
        let answering = threads.spawn(|| {
            let answer = |(round, outputs): (usize, &OutputsState)| {
                together(1, round, round % 16);
                outputs.take_boot_hue_park(true).is_some()
            };
            rounds.iter().enumerate().map(answer).collect::<Vec<_>>()
        });
        let park = |(round, outputs): (usize, &OutputsState)| {
            together(0, round, round / 16 % 16);
            matches!(outputs.park_boot_hue(plan), Parked::FireNow(_))
        };
        let parked: Vec<_> = rounds.iter().enumerate().map(park).collect();
        (parked, answering.join().unwrap())
    });
    for (round, outputs) in rounds.iter().enumerate() {
        let (by_the_park, by_the_answer) = (parked[round], answered[round]);
        assert!(
            by_the_park != by_the_answer,
            "round {round}: resumed by the park {by_the_park}, by the answer {by_the_answer}"
        );
        assert!(!outputs.boot_hue_parked());
    }
}
