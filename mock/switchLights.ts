/**
 * A light switched on or off, written into the keys Rust writes: a strip's own `enabled`, and
 * `lastOutputTargets`. `src-tauri/src/lights/switch.rs` is the rule, and its table the test of it.
 */
import type { HueRuntimeTarget } from "../src/shared/contracts/hue";
import type { LightId } from "../src/shared/contracts/lights";
import type { LedStrip } from "../src/shared/contracts/strips";

export type LightChoice = Readonly<Record<LightId, boolean>>;

export interface SwitchedLights {
  strips: LedStrip[];
  targets: HueRuntimeTarget[];
}

const isWled = ({ transport }: LedStrip) => transport?.kind === "wled";

/** One WLED device runs at a time, so the one that comes on switches the other off. */
function oneWledAtATime(strips: readonly LedStrip[], choice: LightChoice, on: Set<LightId>): void {
  const device = strips.find((strip) => isWled(strip) && on.has(strip.id) && choice[strip.id] === true);
  if (device === undefined) return;
  for (const strip of strips) if (isWled(strip) && strip !== device) on.delete(strip.id);
}

export function switchLights(
  strips: readonly LedStrip[],
  targets: readonly HueRuntimeTarget[],
  choice: LightChoice,
): SwitchedLights {
  const chosen = targets.includes("usb");
  const on = new Set(
    strips
      .filter((strip) => strip.transport !== null && (choice[strip.id] ?? (strip.enabled && chosen)))
      .map(({ id }) => id),
  );
  oneWledAtATime(strips, choice, on);
  const hue = choice.hue ?? targets.includes("hue");
  return {
    strips: strips.map((strip) => (strip.transport === null ? strip : { ...strip, enabled: on.has(strip.id) })),
    targets: [...(on.size > 0 ? (["usb"] as const) : []), ...(hue ? (["hue"] as const) : [])],
  };
}
