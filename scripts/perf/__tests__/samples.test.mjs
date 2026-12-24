import { describe, expect, it } from "vitest";

import { compare, noise, pool, ratio, slower, spread, table } from "../lib/samples.mjs";

const quiet = { profile: "release", othersShare: 0.02, yardstickUs: [100, 101, 102] };
const report = (rows, around = quiet) => ({
  ...around,
  rows: rows.map(([name, samples, unit = "us"]) => ({ name, unit, samples })),
});

describe("samples", () => {
  it("takes a percentile from the samples themselves", () => {
    const samples = Array.from({ length: 100 }, (_, index) => 100 - index);
    expect(spread(samples)).toEqual({ median: 50, p95: 95, p99: 99, max: 100, samples: 100 });
    expect(() => spread([])).toThrow("nothing was measured");
  });

  it("keeps the runs of a row apart", () => {
    const rows = pool([report([["step", [1, 2]]]), report([["step", [3]], ["never", []]])]);
    expect(rows).toEqual([{ name: "step", unit: "us", runs: [[1, 2], [3]] }]);
  });

  it("compares runs that followed each other, so a slow spell is no difference", () => {
    const [head] = pool([10, 30, 10].map((time) => report([["step", [time]]])));
    const [base] = pool([10, 30, 10].map((time) => report([["step", [time]]])));
    expect(ratio(head, base)).toBe(1);
    const [slow] = pool([20, 60, 20].map((time) => report([["step", [time]]])));
    expect(ratio(slow, base)).toBe(2);
    expect(ratio(head, undefined)).toBeNull();
  });

  it("calls a row slower only past the limit, and never a rate or a new row", () => {
    const head = report([["step", [30]], ["close", [11]], ["packets", [60], "/s"], ["new", [5]]]);
    const base = report([["step", [10]], ["close", [10]], ["packets", [20], "/s"]]);
    const rows = compare([head], [base]);
    expect(slower(rows, 1.25).map((row) => row.name)).toEqual(["step"]);
    expect(slower(rows, 4)).toEqual([]);
    expect(table(rows)).toContain("x3.00");
  });

  it("gives no verdict on a busy machine, on a debug build or from an unsteady yardstick", () => {
    const saying = (around) => noise([report([]), report([], { ...quiet, ...around })]);
    expect(saying({})).toEqual([]);
    expect(saying({ othersShare: null })).toEqual([]);
    expect(saying({ othersShare: 0.4 })).toHaveLength(1);
    expect(saying({ yardstickUs: [100, 100, 180] })).toHaveLength(1);
    expect(saying({ profile: "debug, not to be quoted" })).toHaveLength(1);
  });
});
