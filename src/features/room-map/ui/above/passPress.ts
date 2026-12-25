import { pastSlop } from "../objects/dragIntent";

/** What of the picked one, or what else, lies under a client point. */
export interface Under {
  id: string;
  /** A press beside a handle's mark is meant for it. */
  takes: boolean;
}

export interface Passing {
  /** What else than the picked one lies there. */
  under?: (clientX: number, clientY: number) => Under | null;
  /** A press went on to the room. */
  onPassed?: () => void;
}

/** The marks over the room are over it and not in it: what they do not keep goes on to its canvas. */
export function toRoom(event: MouseEvent, make: () => Event) {
  document.elementsFromPoint(event.clientX, event.clientY).find((element) => element instanceof HTMLCanvasElement)?.dispatchEvent(make());
}

/**
 * A handle is taken from further than it is drawn, and so reached over what lies beside the piece: a press there resized
 * the sofa in place of picking the lamp. Whoever is taken so says it by `data-reach`, "handle" or "field", and by
 * `data-mark-px` when it is wider itself than its mark. Off the mark, a press is the room's where something lies that it is meant for; and one on a handle that
 * never moved is a click on the room, but on the mark only where something else lies under it.
 */
export function passPress(layer: HTMLElement, passing: () => Passing) {
  let press: { x: number; y: number; id: number; onMark: boolean; moved: boolean } | null = null;
  let yields: HTMLElement | null = null;
  let passed = false;
  const reachOf = (event: Event) => (event.target instanceof Element ? event.target.closest<HTMLElement>("[data-reach]") : null);
  const onMark = (mark: HTMLElement, { clientX, clientY }: PointerEvent) => {
    const { left, top, width, height } = mark.getBoundingClientRect();
    const across = (size: number) => (mark.dataset.markPx ? Number(mark.dataset.markPx) : size) / 2;
    return Math.abs(clientX - left - width / 2) <= across(width) && Math.abs(clientY - top - height / 2) <= across(height);
  };
  const under = (event: PointerEvent) => passing().under?.(event.clientX, event.clientY) ?? null;
  const hand = (event: PointerEvent, type = event.type) => toRoom(event, () => new PointerEvent(type, event));
  const settle = (event: PointerEvent) => {
    if (!yields) return;
    delete yields.dataset.yields;
    yields = null;
    hand(event, "pointerleave");
  };
  const listening = new AbortController();
  const on = (type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel" | "pointerout", listener: (event: PointerEvent) => void) => layer.addEventListener(type, listener, { signal: listening.signal, capture: true });

  on("pointerdown", (event) => {
    press = null;
    passed = false;
    const mark = reachOf(event);
    if (!mark || event.button !== 0) return;
    const held = onMark(mark, event);
    if (!held && under(event)?.takes) {
      passed = true;
      event.stopPropagation();
      // Else a field's label takes the focus.
      event.preventDefault();
      passing().onPassed?.();
      hand(event);
      return;
    }
    if (mark.dataset.reach === "handle") press = { x: event.clientX, y: event.clientY, id: event.pointerId, onMark: held, moved: false };
  });
  on("pointermove", (event) => {
    if (press) {
      press.moved ||= pastSlop(press.x, press.y, event.clientX, event.clientY);
      return;
    }
    if (event.buttons) return;
    const mark = reachOf(event);
    if (!mark || onMark(mark, event) || !under(event)?.takes) {
      settle(event);
      return;
    }
    if (yields !== mark) settle(event);
    yields = mark;
    mark.dataset.yields = "";
    hand(event);
  });
  on("pointerout", settle);
  on("pointerup", (event) => {
    const p = press;
    press = null;
    if (!p || p.moved || p.id !== event.pointerId || (p.onMark && !under(event))) return;
    hand(event, "pointerdown");
    hand(event);
  });
  on("pointercancel", () => {
    press = null;
  });
  layer.addEventListener(
    "click",
    (event) => {
      if (passed) event.preventDefault();
      passed = false;
    },
    { signal: listening.signal, capture: true },
  );
  return () => listening.abort();
}
