//! What the lights cost on this machine: how long each step of the worker takes, and how long a
//! picture takes to reach an output. Nothing here is a check, because a wall clock is one only on a
//! quiet machine; what holds everywhere is counted, or run on a clock of its own, in the ordinary
//! tests. docs/architecture/testing-and-verification.md, "The bench".
//!
//! `cargo test --release --lib -- --ignored --nocapture --test-threads=1 bench_`
//!
//! A child of `lighting_mode`, whose private types it drives.

mod clips;
#[cfg(target_os = "windows")]
mod live;
mod machine;
mod report;
mod sends;
mod steps;
#[cfg(target_os = "windows")]
mod tray;
mod yardstick;

use report::Report;

/// One round measures everything once. The rounds follow each other, so what the machine does
/// meanwhile falls on every row alike.
const ROUNDS: usize = 20;

/// `LUMASYNC_BENCH_ROUNDS=1` is one turn of a comparison (`scripts/perf/bench.mjs`), which takes the
/// turns of two builds by itself.
fn rounds() -> usize {
    std::env::var("LUMASYNC_BENCH_ROUNDS")
        .ok()
        .and_then(|rounds| rounds.parse().ok())
        .unwrap_or(ROUNDS)
}

/// A minute or two.
#[test]
#[ignore = "a report, for a release build on a quiet machine"]
fn bench_steps() {
    let mut report = Report::new("steps");
    steps::measure(&mut report, rounds());
    report.finish();
}

/// About three minutes, whatever the machine.
#[test]
#[ignore = "a report in real time, for a release build on a quiet machine"]
fn bench_sends() {
    let mut report = Report::new("sends");
    sends::measure(&mut report, rounds());
    report.finish();
}
