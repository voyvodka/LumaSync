//! The launch restore parking for the bridge while the health monitor hears from it.

use std::hint::spin_loop;
use std::sync::atomic::{AtomicUsize, Ordering};

use super::super::snapshot::HueLeftOutReason;
use super::super::LightingModeKind;
use super::{BootRetryPlan, OutputsState, Parked};

/// The bridge answers once at a launch. An answer that landed while the restore was parking found no
/// plan and was not told again, so Hue stayed dark for the session.
#[test]
fn an_answer_that_lands_while_the_restore_parks_is_not_lost() {
    let plan = BootRetryPlan::Resume {
        kind: LightingModeKind::Solid,
        left_out: HueLeftOutReason::Unreachable,
        since: 0,
    };
    for round in 0..20_000 {
        let outputs = OutputsState::default();
        // Spun rather than slept on, with each side late in turn: the gap is some nanoseconds wide.
        let here = AtomicUsize::new(0);
        let together = |late: usize| {
            here.fetch_add(1, Ordering::SeqCst);
            while here.load(Ordering::SeqCst) < 2 {
                spin_loop();
            }
            (0..late).for_each(|_| spin_loop());
        };
        let (parked, answered) = std::thread::scope(|threads| {
            let answer = threads.spawn(|| {
                together(round % 16);
                outputs.take_boot_hue_park(true)
            });
            together(round / 16 % 16);
            let parked = outputs.park_boot_hue(plan);
            (parked, answer.join().unwrap())
        });
        let by_the_park = matches!(parked, Parked::FireNow(_));
        assert!(
            by_the_park != answered.is_some(),
            "round {round}: resumed by the park {by_the_park}, by the answer {}",
            answered.is_some()
        );
        assert!(!outputs.boot_hue_parked());
    }
}
