//! The table, and the same numbers as a file for `scripts/perf/bench.mjs`.

use std::path::PathBuf;

use serde_json::json;

use super::yardstick::{Verdict, Yardstick};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Spread {
    pub(super) median: f64,
    pub(super) p95: f64,
    pub(super) p99: f64,
    pub(super) max: f64,
}

impl Spread {
    /// The smallest value that so many of the samples do not exceed.
    pub(super) fn of(samples: &[f64]) -> Self {
        assert!(!samples.is_empty(), "nothing was measured");
        let mut sorted = samples.to_vec();
        sorted.sort_by(f64::total_cmp);
        let at = |share: f64| sorted[(sorted.len() as f64 * share).ceil() as usize - 1];
        Self {
            median: at(0.5),
            p95: at(0.95),
            p99: at(0.99),
            max: at(1.0),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Unit {
    Micros,
    Millis,
    PerSecond,
    #[cfg(target_os = "windows")]
    Megabytes,
}

impl Unit {
    fn name(self) -> &'static str {
        match self {
            Self::Micros => "us",
            Self::Millis => "ms",
            Self::PerSecond => "/s",
            #[cfg(target_os = "windows")]
            Self::Megabytes => "MB",
        }
    }
}

struct Row {
    name: String,
    unit: Unit,
    samples: Vec<f64>,
}

pub(super) struct Report {
    bench: &'static str,
    yardstick: Yardstick,
    rows: Vec<Row>,
}

impl Report {
    pub(super) fn new(bench: &'static str) -> Self {
        Self {
            bench,
            yardstick: Yardstick::new(),
            rows: Vec::new(),
        }
    }

    /// More samples of the row called `name`, which starts with its first. The yardstick runs
    /// before each lot.
    pub(super) fn add(&mut self, name: &str, unit: Unit, samples: impl IntoIterator<Item = f64>) {
        self.yardstick.run();
        let row = match self.rows.iter().position(|row| row.name == name) {
            Some(at) => &mut self.rows[at],
            None => self.rows.push_mut(Row {
                name: name.to_string(),
                unit,
                samples: Vec::new(),
            }),
        };
        row.samples.extend(samples);
    }

    pub(super) fn finish(self) {
        let verdict = self.yardstick.verdict();
        print!("{}", self.table(&verdict));
        if let Ok(folder) = std::env::var("LUMASYNC_BENCH_DIR") {
            let path = PathBuf::from(folder).join(format!("{}.json", self.bench));
            std::fs::write(&path, self.json(&verdict).to_string())
                .unwrap_or_else(|error| panic!("{} was not written: {error}", path.display()));
        }
    }

    fn table(&self, verdict: &Verdict) -> String {
        let profile = profile();
        let mut table = format!(
            "\n{} ({profile}, {} {}, {} processors)\n  {:<52} {:>9} {:>9} {:>9} {:>9} {:>7}\n",
            self.bench,
            std::env::consts::OS,
            std::env::consts::ARCH,
            processors(),
            "",
            "median",
            "p95",
            "p99",
            "max",
            "n"
        );
        for row in self.rows.iter().filter(|row| !row.samples.is_empty()) {
            let Spread {
                median,
                p95,
                p99,
                max,
            } = Spread::of(&row.samples);
            table += &format!(
                "  {:<52} {median:>9.1} {p95:>9.1} {p99:>9.1} {max:>9.1} {:>7}  {}\n",
                row.name,
                row.samples.len(),
                row.unit.name()
            );
        }
        table += &if verdict.noise.is_empty() {
            "  quiet\n".to_string()
        } else {
            format!("  NOISY, no verdict: {}\n", verdict.noise.join("; "))
        };
        table
    }

    fn json(&self, verdict: &Verdict) -> serde_json::Value {
        json!({
            "bench": self.bench,
            "profile": profile(),
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "processors": processors(),
            "noise": verdict.noise,
            "othersShare": verdict.others_share,
            "yardstickUs": verdict.samples_us,
            "rows": self.rows.iter().map(|row| json!({
                "name": row.name,
                "unit": row.unit.name(),
                "samples": row.samples,
            })).collect::<Vec<_>>(),
        })
    }
}

fn profile() -> &'static str {
    if cfg!(debug_assertions) {
        "debug, not to be quoted"
    } else {
        "release"
    }
}

fn processors() -> usize {
    std::thread::available_parallelism().map_or(0, usize::from)
}
