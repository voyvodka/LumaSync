import type { LightingTuning, RetuneLightingResult } from "@/shared/contracts/lightingRuntime";
import {
  LIGHTING_MODE_KIND,
  normalizeAmbilightPayload,
  normalizeEffectPayload,
  normalizeSolidColorPayload,
  type LightingModeConfig,
} from "@/shared/contracts/mode";

export interface RetuneCoalescer {
  /** The newest value of a drag. Sent now, or after the one in flight. */
  push: (tuning: LightingTuning) => void;
  /** A kind change made the last value stale: the next push is sent even if equal. */
  reset: () => void;
  /**
   * What the snapshot this window holds says runs of the running kind (`tuningOf`), `null` when
   * nothing. Another window's retune reaches this one only so; once what runs differs from the
   * last value sent, a push equal to that value is sent again.
   */
  observe: (running: LightingTuning | null) => void;
}

/** A change within `next`'s kind as the retune that carries it; `null` when it brings no payload for that kind. */
export function tuningOf(next: LightingModeConfig): LightingTuning | null {
  switch (next.kind) {
    case LIGHTING_MODE_KIND.SOLID:
      return next.solid ? { solid: normalizeSolidColorPayload(next.solid) } : null;
    case LIGHTING_MODE_KIND.AMBILIGHT:
      return next.ambilight ? { ambilight: normalizeAmbilightPayload(next.ambilight) } : null;
    case LIGHTING_MODE_KIND.EFFECT:
      return next.effect ? { effect: normalizeEffectPayload(next.effect) } : null;
    default:
      return null;
  }
}

/** Key-order independent, so two renders building the same payload collapse. */
function signature(tuning: LightingTuning): string {
  return JSON.stringify(tuning, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  );
}

/** `tuning` with what `other` says of the painting, where it names none itself. */
function withPainted(tuning: LightingTuning, other: LightingTuning | null | undefined): LightingTuning {
  const painted = other?.solid?.painted;
  return tuning.solid && !tuning.solid.painted && painted ? { ...tuning, solid: { ...tuning.solid, painted } } : tuning;
}

/** The same light: one that names no painting has the one that runs, and one that runs without says so by leaving it out. */
function runsAsSent(running: LightingTuning, sent: LightingTuning): boolean {
  const said = running.solid ? { ...running, solid: { ...running.solid, painted: running.solid.painted ?? {} } } : running;
  return signature(said) === signature(withPainted(sent, said));
}

/**
 * At most one `retune_lighting` in flight and one waiting, the waiting one
 * always the newest. A drag that commits faster than the backend answers
 * sends its first and last values and skips the ones in between; a value
 * equal to the last one sent is not sent at all, unless that send failed or
 * a snapshot since showed something else running. This is what keeps a slider
 * drag, or a re-render that rebuilds the same payload, from becoming a storm.
 * A scene is a press, not a step of a drag: it says what the brightness after it
 * means, so one that waits is sent before the value that came after it. A value that names no
 * painting takes on what the one it replaces said of it, or a brightness would drop the colour for all before it.
 */
export function createRetuneCoalescer(
  send: (tuning: LightingTuning) => Promise<RetuneLightingResult>,
): RetuneCoalescer {
  let inFlight: string | null = null;
  let pending: LightingTuning[] = [];
  let lastSent: string | null = null;
  let lastTuning: LightingTuning | null = null;

  const start = (tuning: LightingTuning, sig: string) => {
    inFlight = sig;
    lastSent = sig;
    lastTuning = tuning;
    void send(tuning)
      .catch((error) => {
        console.error("[LumaSync] retune_lighting failed:", error);
        if (lastSent === sig) lastSent = null;
      })
      .finally(() => {
        inFlight = null;
        const next = pending.shift();
        if (next !== undefined) start(next, signature(next));
      });
  };

  return {
    push: (next) => {
      const waiting = pending[pending.length - 1];
      const tuning = waiting && !waiting.scene && !next.scene ? withPainted(next, waiting) : next;
      const sig = signature(tuning);
      if (inFlight !== null) {
        const scenes = pending.filter(({ scene }) => scene);
        // Back to the value in flight: nothing more needs to go.
        pending = scenes.length === 0 && sig === inFlight ? [] : tuning.scene ? [tuning] : [...scenes, tuning];
        return;
      }
      if (sig === lastSent) return;
      start(tuning, sig);
    },
    reset: () => {
      lastSent = null;
      pending = [];
    },
    // Clears only, never adopts: a drag's own publishes lag its sends, so a stale
    // snapshot taken as what runs would drop the value it has not caught up to yet.
    observe: (running) => {
      if (lastSent !== null && (running === null || lastTuning === null || !runsAsSent(running, lastTuning))) lastSent = null;
    },
  };
}
