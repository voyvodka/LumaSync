// A new paint on something that stands: the room is built again with it, and its colours go over from the old ones.
import type { BufferAttribute, BufferGeometry, Color } from "three";

/** One part's stretch of a mesh's vertex colours. */
interface PaintRun {
  colour: BufferAttribute;
  start: number;
  count: number;
}

/** Each thing's parts in the order they were made: a white paint is in another mesh than an oak one, the part the same. */
export interface Painted {
  parts: Map<string, PaintRun[]>;
  /** The zones' lines, whose colour is their materials'. */
  tints: ReadonlyMap<string, readonly Color[]>;
}

export function noteRun(parts: Painted["parts"], owner: string, at: number, geometry: BufferGeometry, start: number, count: number): void {
  const runs = parts.get(owner) ?? [];
  parts.set(owner, runs);
  runs[at] = { colour: geometry.getAttribute("color") as BufferAttribute, start, count };
}

/** Puts `to` back into the colours `from` has now, and hands back what takes it over to its own: 0 to 1. Null where
 *  nothing was painted anew. A thing made of other parts than before is left as it is. */
export function recolour(from: Painted, to: Painted): ((share: number) => void) | null {
  const moves = [...to.parts].flatMap(([owner, runs]) => {
    const was = from.parts.get(owner);
    if (was?.length !== runs.length) return [];
    return runs.flatMap((run, i) => {
      const old = was[i];
      if (!old || !run || old.count !== run.count) return [];
      const [had, has] = [old.colour.array, run.colour.array];
      const [there, here, length] = [old.start * 3, run.start * 3, run.count * 3];
      // Looked through where they lie: every edit builds the room again, and hardly one of them paints.
      for (let k = 0; k < length; k++) if (had[there + k] !== has[here + k]) return [{ run, a: had.slice(there, there + length), b: has.slice(here, here + length) }];
      return [];
    });
  });
  const tints = [...to.tints].flatMap(([id, own]) =>
    own.flatMap((tint, i) => {
      const old = from.tints.get(id)?.[i];
      return old && !old.equals(tint) ? [{ tint, a: old.clone(), b: tint.clone() }] : [];
    }),
  );
  if (moves.length + tints.length === 0) return null;
  const set = (share: number) => {
    for (const { tint, a, b } of tints) tint.lerpColors(a, b, share);
    for (const { run, a, b } of moves) {
      const { colour, start } = run;
      for (let k = 0; k < a.length; k++) colour.array[start * 3 + k] = a[k]! + (b[k]! - a[k]!) * share;
      colour.addUpdateRange(start * 3, a.length);
      colour.needsUpdate = true;
    }
  };
  set(0);
  return set;
}
