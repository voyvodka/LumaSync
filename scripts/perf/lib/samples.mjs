// What a pile of samples says, and what two builds' piles say beside each other. The same rules as
// `src-tauri/src/bench/{report,yardstick}.rs`, which one run judges itself by.

const STEADY = 1.2;
const OTHERS = 0.1;

/** Why a run beside others who used `share` of the processors means nothing; `null` when it does. */
export const crowded = (share) => (share > OTHERS ? `other processes used ${(share * 100).toFixed(0)} % of the processors` : null);

export function spread(samples) {
  if (samples.length === 0) throw new Error("nothing was measured");
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (share) => sorted[Math.ceil(sorted.length * share) - 1];
  return { median: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1), samples: sorted.length };
}

/** The reports one build's runs wrote, as one: its rows with a list of samples a run. */
export function pool(reports) {
  const rows = new Map();
  reports.forEach((report, run) => {
    for (const { name, unit, samples } of report.rows) {
      if (samples.length === 0) continue;
      const row = rows.get(name) ?? { name, unit, runs: [] };
      row.runs[run] = samples;
      rows.set(name, row);
    }
  });
  return [...rows.values()];
}

/** Why the numbers of these runs mean nothing; empty on a quiet machine. */
export function noise(reports) {
  const why = [];
  const { median, p95 } = spread(reports.flatMap((report) => report.yardstickUs));
  if (p95 > median * STEADY) {
    why.push(`the yardstick took ${median.toFixed(0)} us at the median and ${p95.toFixed(0)} at the 95th percentile`);
  }
  const shares = reports.map((report) => report.othersShare).filter((share) => share !== null);
  const others = shares.reduce((sum, share) => sum + share, 0) / shares.length;
  if (crowded(others) !== null) why.push(crowded(others));
  if (reports.some((report) => report.profile !== "release")) why.push("not a release build");
  return why;
}

const median = (samples) => spread(samples).median;

/**
 * How much slower `head` is than `base` in a row, from the runs that followed each other: what slows
 * the machine for a while slows both of a pair. `null` where one of them has no such row.
 */
export function ratio(head, base) {
  if (base === undefined || head.unit !== base.unit) return null;
  const pairs = head.runs.flatMap((samples, run) =>
    base.runs[run] === undefined ? [] : [median(samples) / median(base.runs[run])],
  );
  return pairs.length === 0 ? null : median(pairs);
}

/** The rows of `head` that take more than `limit` times as long; a rate is no time. */
export function slower(rows, limit) {
  return rows.filter((row) => row.unit !== "/s" && row.ratio !== null && row.ratio > limit);
}

export function compare(headReports, baseReports) {
  const base = new Map(pool(baseReports).map((row) => [row.name, row]));
  return pool(headReports).map((row) => {
    const before = base.get(row.name);
    return {
      name: row.name,
      unit: row.unit,
      ...spread(row.runs.flat()),
      base: before === undefined ? null : spread(before.runs.flat()),
      ratio: ratio(row, before),
    };
  });
}

export function table(rows) {
  const number = (value) => value.toFixed(1).padStart(9);
  const width = Math.max(...rows.map((row) => row.name.length));
  const lines = rows.map((row) => {
    const before = row.base === null ? "" : `${number(row.base.median)}  x${(row.ratio ?? 0).toFixed(2)}`;
    return `${row.name.padEnd(width)}${number(row.median)}${number(row.p95)}${number(row.p99)}${number(row.max)}${String(row.samples).padStart(7)} ${row.unit}${before}`;
  });
  const heads = ["median", "p95", "p99", "max"].map((head) => head.padStart(9)).join("");
  const against = rows.some((row) => row.base !== null) ? "    base median, times it" : "";
  return [`${"".padEnd(width)}${heads}${"n".padStart(7)}${against}`, ...lines].join("\n");
}
