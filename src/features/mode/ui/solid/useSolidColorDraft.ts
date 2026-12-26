import { useEffect, useState } from "react";

import { isSamePainted, type Painted } from "@/shared/contracts/painting";
import { kelvinToRgb } from "@/shared/lib/color";
import { useThrottledCommit } from "@/shared/lib/useThrottledCommit";

/** `kelvin` present: Solid's White tab, its colour that temperature's white. A colour or a white here is for all
 *  the lights: `painted: {}` takes back what was painted. A brightness names none and leaves it. */
export interface SolidDraft {
  r: number;
  g: number;
  b: number;
  brightness: number;
  kelvin?: number | null;
  painted?: Painted | null;
}

const SOLID_COMMIT_MIN_INTERVAL_MS = 50;

function isSameSolidDraft(left: SolidDraft, right: SolidDraft): boolean {
  return (
    left.r === right.r &&
    left.g === right.g &&
    left.b === right.b &&
    (left.kelvin ?? null) === (right.kelvin ?? null) &&
    isSamePainted(left.painted, right.painted) &&
    Math.abs(left.brightness - right.brightness) < 0.001
  );
}

const isPainted = ({ painted }: SolidDraft) => painted != null && Object.keys(painted).length > 0;
const isSameColour = (a: SolidDraft, b: SolidDraft) =>
  a.kelvin != null || b.kelvin != null ? a.kelvin === b.kelvin : a.r === b.r && a.g === b.g && a.b === b.b;

/** The painting that a colour for all of them last took back, and the colour that did. Whichever page it was done
 *  on, both can put it back: until the lights show anything else. */
let before: { look: SolidDraft; by: SolidDraft } | null = null;

/** Test seam. */
export function __forgetPaintingForTests(): void {
  before = null;
}

export interface UseSolidColorDraftOptions {
  incoming: SolidDraft;
  onCommit: (draft: SolidDraft) => void;
}

export function useSolidColorDraft({ incoming, onCommit }: UseSolidColorDraftOptions) {
  const [draft, setDraft] = useState<SolidDraft>(incoming);
  const throttle = useThrottledCommit(onCommit, SOLID_COMMIT_MIN_INTERVAL_MS);

  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the fields, not the object callers rebuild every render
  useEffect(() => {
    if (throttle.isPending()) return;
    setDraft((prev) => (isSameSolidDraft(prev, incoming) ? prev : incoming));
  }, [incoming.brightness, incoming.b, incoming.g, incoming.r, incoming.kelvin, JSON.stringify(incoming.painted ?? {})]);

  const send = (next: SolidDraft) => {
    setDraft(next);
    throttle.push(next);
  };
  const isOver = before !== null && !isPainted(draft) && isSameColour(draft, before.by);
  const sendForAll = (next: SolidDraft) => {
    before = isPainted(draft) ? { look: draft, by: next } : isOver ? { ...before!, by: next } : null;
    send(next);
  };

  /** A picked colour is Colour, not White: it drops the temperature. */
  const setColor = (color: { r: number; g: number; b: number }) => {
    const { kelvin: _white, ...rest } = draft;
    sendForAll({ ...rest, ...color, painted: {} });
  };

  const setKelvin = (kelvin: number) => {
    sendForAll({ ...draft, ...kelvinToRgb(kelvin), kelvin, painted: {} });
  };

  const setBrightness = (brightness: number) => {
    const next = { ...draft, brightness: Number.isFinite(brightness) ? brightness : draft.brightness };
    setDraft(next);
    const { painted, ...bare } = next;
    // A colour just picked may not be sent yet, and this takes its place.
    const takesItBack = painted != null && Object.keys(painted).length === 0;
    throttle.push(takesItBack || throttle.isPending() ? next : bare);
  };

  /** Lights in colours of their own, the colour of all as it is; `{}` where none is left. */
  const setPainted = (painted: Painted) => send({ ...draft, painted });

  /** The painting the last colour for all took back, with the colour there was under it; null where there is none. */
  const putBack = isOver
    ? () => {
        const { look } = before!;
        before = null;
        send({ ...look, brightness: draft.brightness });
      }
    : null;

  return { draft, setColor, setKelvin, setBrightness, setPainted, putBack };
}
