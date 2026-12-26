// The lights of the app, for the calls that set them: they do what `outputs/outside.rs` does with a request that nobody
// stands in the way of.
import type { LightingRuntimeSnapshot, OutsideRequest } from "@/shared/contracts/lightingRuntime";
import type { LightRow } from "@/shared/contracts/lights";
import type { LightingModeConfig } from "@/shared/contracts/mode";
import { outputsResult, runtimeSnapshot } from "@/test/lightingRuntime";

export const double: { runs: LightingRuntimeSnapshot; rows: LightRow[] } = { runs: runtimeSnapshot(), rows: [] };

export function play(mode: LightingModeConfig, more: Partial<LightingRuntimeSnapshot> = {}): void {
  double.runs = runtimeSnapshot({ mode, brightness: 0.8, ...more });
}

export async function does(request: OutsideRequest) {
  const { runs } = double;
  const mode = request.mode ?? runs.mode;
  const level = request.scene?.level ?? null;
  const brightness = level === null ? (request.brightness ?? runs.brightness) : runs.brightness;
  play({ ...mode, level: level === null ? null : (request.brightness ?? level) }, { brightness });
  double.rows = double.rows.map((row) => {
    const isAway = row.state !== "lit" && row.state !== "ready";
    return { ...row, on: request.lights?.[row.id] ?? row.on, state: isAway ? row.state : mode.kind === "off" ? "ready" : "lit" };
  });
  return outputsResult("OUTPUTS_APPLIED", double.runs);
}
