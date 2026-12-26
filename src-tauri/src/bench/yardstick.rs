//! Whether the machine was quiet enough for its numbers to mean something.

use std::hint::black_box;
use std::time::Instant;

use super::machine::{CpuTimes, LoadWatch};
use super::report::Spread;

/// The yardstick's 95th percentile may be this much above its median.
const STEADY: f64 = 1.2;
/// Other processes may take this much of all processors.
const OTHERS: f64 = 0.10;

const BLOCK: usize = 16 * 1024;
const PASSES: usize = 8;

/// A fixed piece of work, run between the measured ones. It never changes, or no two reports can be
/// held against each other.
pub(super) struct Yardstick {
    block: Vec<u32>,
    samples_us: Vec<f64>,
    load: LoadWatch,
}

impl Yardstick {
    pub(super) fn new() -> Self {
        Self {
            block: (0..BLOCK as u32).collect(),
            samples_us: Vec::new(),
            load: LoadWatch::start(),
        }
    }

    pub(super) fn run(&mut self) {
        const RUNS: usize = 5;
        // Not counted: it finds the cache full of what was measured before it.
        self.work();
        for _ in 0..RUNS {
            let started = Instant::now();
            self.work();
            self.samples_us.push(started.elapsed().as_secs_f64() * 1e6);
        }
    }

    fn work(&mut self) {
        for _ in 0..PASSES {
            let mut last = 0x9E37_79B9_u32;
            for value in &mut self.block {
                last = (*value ^ last).wrapping_mul(0x0100_0193).rotate_left(5);
                *value = last;
            }
        }
        black_box(&mut self.block);
    }

    pub(super) fn verdict(&self) -> Verdict {
        Verdict::of(&self.samples_us, self.load.others_share())
    }
}

#[derive(Debug, PartialEq)]
pub(super) struct Verdict {
    pub(super) samples_us: Vec<f64>,
    /// `None` where the system does not say.
    pub(super) others_share: Option<f64>,
    /// Empty on a quiet machine.
    pub(super) noise: Vec<String>,
}

impl Verdict {
    fn of(samples_us: &[f64], others_share: Option<f64>) -> Self {
        let mut noise = Vec::new();
        let spread = Spread::of(samples_us);
        if spread.p95 > spread.median * STEADY {
            noise.push(format!(
                "the yardstick took {:.0} us at the median and {:.0} at the 95th percentile",
                spread.median, spread.p95
            ));
        }
        if let Some(share) = others_share.filter(|share| *share > OTHERS) {
            noise.push(format!(
                "other processes used {:.0} % of the processors",
                share * 100.0
            ));
        }
        Self {
            samples_us: samples_us.to_vec(),
            others_share,
            noise,
        }
    }
}

/// What everybody but this process used between two readings, as a share of all processors.
pub(super) fn others_share(from: CpuTimes, to: CpuTimes) -> Option<f64> {
    let total = to.total - from.total;
    let others = (to.busy - from.busy) - (to.own - from.own);
    (total > 0.0).then(|| (others / total).clamp(0.0, 1.0))
}
