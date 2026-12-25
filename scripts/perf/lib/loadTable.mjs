// What the loads of the whole app cost, as a table.

import { crowded } from "./samples.mjs";

/** Why the numbers of a load mean nothing, or `null`. */
export const noiseOf = (result) => crowded(result.othersShare);

const cell = (value, digits, more = "") => `${value === null ? "-" : value.toFixed(digits)}${more}`.padStart(9);

const line = (label, part) =>
  [
    label.padEnd(28),
    cell(part.cpuPercentOfOneCore, 2),
    cell(part.gpuPercent, 2),
    cell(part.switchesPerSecond, 0, part.threadsEnded > 0 ? "+" : ""),
    cell(part.privateMb, 0),
    cell(part.handles, 0),
  ].join("");

export function table(results) {
  const heads = ["cpu %", "gpu %", "wakes/s", "MB", "handles"].map((head) => head.padStart(9)).join("");
  return [
    `${"".padEnd(28)}${heads}   cpu: of one core; wakes: context switches, at least where a + says that a thread ended`,
    ...results.flatMap((result) => {
      if (result.failed !== undefined) return [`${result.name.padEnd(28)}not measured: ${result.failed}`];
      const noise = noiseOf(result);
      return [
        `${line(result.name, result.program)}   ${result.packetsPerSecond.toFixed(1)} packets/s`,
        line(`  page, ${result.page.processes} processes`, result.page),
        ...(noise === null ? [] : [`  NOISY: ${noise}`]),
      ];
    }),
  ].join("\n");
}
