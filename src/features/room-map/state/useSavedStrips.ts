import { portOf, stripRows } from "@/features/lights/model/stripRows";
import { lightsStore, sameRows } from "@/features/lights/state/lightsStore";
import type { SavedStrip } from "@/features/strips/model/placementStrip";
import type { LightsSnapshot } from "@/shared/contracts/lights";
import { useRevisioned, type Held } from "@/shared/lib/revisionedStore";

const NONE: readonly SavedStrip[] = [];
/** The array handed out last, for a map opened again. */
let last: readonly SavedStrip[] = NONE;

function drawnStrips({ snapshot, unread }: Held<LightsSnapshot>): readonly SavedStrip[] | null {
  // Not read, the room is drawn all the same, its backlight without a shape.
  if (snapshot === null) return unread ? NONE : null;
  return stripRows(snapshot.lights).map((row) => {
    const portName = portOf(row);
    return { id: row.id, transport: portName === null ? null : { kind: "serial", portName }, ...(row.layout ? { layout: row.layout } : {}), ...(row.tape ? { tape: row.tape } : {}) };
  });
}

/** The saved strips as the room draws them; null until they are known. The same array while nothing drawn
 *  of them changed, since the 3D room is built again for a new one: a light's state is none of it. */
export function useSavedStrips(): readonly SavedStrip[] | null {
  const strips = useRevisioned(lightsStore, drawnStrips, sameRows);
  if (strips !== null && !sameRows(strips, last)) last = strips;
  return strips && last;
}
