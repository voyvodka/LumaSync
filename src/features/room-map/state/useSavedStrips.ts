import { type RoomStrip, roomStripsOf } from "@/features/lights/model/stripRows";
import { lightsStore, sameRows } from "@/features/lights/state/lightsStore";
import type { LightsSnapshot } from "@/shared/contracts/lights";
import { useRevisioned, type Held } from "@/shared/lib/revisionedStore";

const NONE: readonly RoomStrip[] = [];
/** The array handed out last, for a map opened again. */
let last: readonly RoomStrip[] = NONE;

function drawnStrips({ snapshot, unread }: Held<LightsSnapshot>): readonly RoomStrip[] | null {
  // Not read, the room is drawn all the same, its backlight without a shape.
  if (snapshot === null) return unread ? NONE : null;
  return roomStripsOf(snapshot.lights);
}

/** The lights that can be a strip in the room, for a write that has the file's own strips alone. */
export const brandStrips = (): readonly RoomStrip[] => roomStripsOf(lightsStore.store.get().snapshot?.lights ?? []).filter(({ isBrand }) => isBrand);

/** The saved strips as the room draws them; null until they are known. The same array while nothing drawn
 *  of them changed, since the 3D room is built again for a new one: a light's state is none of it. */
export function useSavedStrips(): readonly RoomStrip[] | null {
  const strips = useRevisioned(lightsStore, drawnStrips, sameRows);
  if (strips !== null && !sameRows(strips, last)) last = strips;
  return strips && last;
}
