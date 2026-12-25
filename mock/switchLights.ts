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

const isCable = ({ transport }: LedStrip) => transport?.kind === "serial";
const isWled = ({ transport }: LedStrip) => transport?.kind === "wled";

/** Cables or one WLED device run at a time, so the one that comes on switches the other kind off. */
function oneKindAtATime(strips: readonly LedStrip[], choice: LightChoice, on: Set<LightId>): void {
  const asked = strips.filter(({ id }) => on.has(id) && choice[id] === true);
  const cables = asked.some(isCable);
  const device = asked.find(isWled);
  for (const strip of strips) {
    const leaves = cables ? isWled(strip) : device !== undefined && strip !== device && (isCable(strip) || isWled(strip));
    if (leaves) on.delete(strip.id);
  }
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
  oneKindAtATime(strips, choice, on);
  const hue = choice.hue ?? targets.includes("hue");
  return {
    strips: strips.map((strip) => (strip.transport === null ? strip : { ...strip, enabled: on.has(strip.id) })),
    targets: [...(on.size > 0 ? (["usb"] as const) : []), ...(hue ? (["hue"] as const) : [])],
  };
}
