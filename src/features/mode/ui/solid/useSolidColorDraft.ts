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
const colourOf = ({ r, g, b, kelvin }: SolidDraft) => (kelvin != null ? `${kelvin} K` : `${r},${g},${b}`);

/** The painting that a colour for all of them last took back, and every colour chosen since: a drag's answers lag it, so
 *  what runs may be any step of it. Whichever page it was done on, both can put it back, until the lights show a
 *  colour that was not chosen here. */
let before: { look: SolidDraft; since: Set<string> } | null = null;

/** Test seam. */
export function __forgetPaintingForTests(): void {
  before = null;
}

export interface UseSolidColorDraftOptions {
  incoming: SolidDraft;
  /** Solid is what runs. A step that still waits as it ends would start it again, over an Off too. */
  isRunning: boolean;
  onCommit: (draft: SolidDraft) => void;
}

export function useSolidColorDraft({ incoming, isRunning, onCommit }: UseSolidColorDraftOptions) {
  const [draft, setDraft] = useState<SolidDraft>(incoming);
  const throttle = useThrottledCommit((next: SolidDraft) => {
    if (isRunning) onCommit(next);
  }, SOLID_COMMIT_MIN_INTERVAL_MS);

  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the fields, not the object callers rebuild every render
  useEffect(() => {
    if (throttle.isPending()) return;
    setDraft((prev) => (isSameSolidDraft(prev, incoming) ? prev : incoming));
  }, [incoming.brightness, incoming.b, incoming.g, incoming.r, incoming.kelvin, JSON.stringify(incoming.painted ?? {})]);

  const send = (next: SolidDraft) => {
    setDraft(next);
    throttle.push(next);
  };
  const isOver = before !== null && !isPainted(draft) && before.since.has(colourOf(draft));
  const sendForAll = (next: SolidDraft) => {
    if (isPainted(draft)) before = { look: draft, since: new Set(isSamePainted(before?.look.painted, draft.painted) ? before?.since : []) };
    else if (!isOver) before = null;
    before?.since.add(colourOf(next));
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
