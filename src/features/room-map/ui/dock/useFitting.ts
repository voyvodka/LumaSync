import { type RefObject, useLayoutEffect, useRef, useState } from "react";

import type { Field } from "./card";

/** The window's widths the bar changes at; the same two are in the dock's stylesheets. */
const NARROW_MAX = 980;
const WIDE_MIN = 1360;
export type BarSize = "narrow" | "middle" | "wide";
const barSize = (): BarSize => (window.innerWidth <= NARROW_MAX ? "narrow" : window.innerWidth >= WIDE_MIN ? "wide" : "middle");

const COLUMN = 40;
const GAP = 8;

export function fieldWidth(field: Field, size: BarSize): number {
  const span = (size === "narrow" && field.narrow) || (size === "wide" && field.wide) || field.span;
  return span * (COLUMN + GAP) - GAP;
}

/** Which of the bar's fields fit in `width` px, the least used giving way first; the rest go under "More". */
export function fitFields(quick: readonly Field[], width: number, size: BarSize): { shown: Field[]; rest: Field[] } {
  let left = width + GAP;
  const kept = new Set<string>();
  for (const rank of [1, 2] as const) {
    for (const field of quick) {
      if (field.rank !== rank || kept.has(field.key)) continue;
      const together = field.pair ? quick.filter((f) => f.pair === field.pair) : [field];
      const need = together.reduce((sum, f) => sum + fieldWidth(f, size) + GAP, 0);
      if (need > left) {
        // What does not fit ends the row: a later, less used one must not jump the queue.
        left = 0;
        continue;
      }
      left -= need;
      for (const f of together) kept.add(f.key);
    }
  }
  return { shown: quick.filter((f) => kept.has(f.key)), rest: quick.filter((f) => !kept.has(f.key)) };
}

/** `fitFields` for the element the fields sit in, measured before each paint. `kept` px of it are for something else, and
 *  `free` is what the fields leave of it. */
export function useFitting(quick: readonly Field[], kept = 0): { ref: RefObject<HTMLDivElement | null>; size: BarSize; shown: Field[]; rest: Field[]; free: number } {
  const ref = useRef<HTMLDivElement | null>(null);
  const [space, setSpace] = useState<{ width: number; size: BarSize }>(() => ({ width: 0, size: barSize() }));
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const read = () => {
      const next = { width: node.offsetWidth, size: barSize() };
      setSpace((was) => (was.width === next.width && was.size === next.size ? was : next));
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // Not laid out yet: every field but those always under "More".
  const width = space.width > 0 ? space.width : Number.POSITIVE_INFINITY;
  const fitted = fitFields(quick, width - kept, space.size);
  return { ref, size: space.size, ...fitted, free: fitted.shown.reduce((left, field) => left - fieldWidth(field, space.size) - GAP, width) };
}
