import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import { takenOver } from "./followedScreen";
import { parseObjectId } from "./objectId";
import { type RoomObjectContext, roomObjectAdapter } from "./roomObjectKinds";

/** What deleting every one of `ids` changes, folded over one map: removed one by one, each was
 *  written from the same stale map and only the last removal stuck. A Hue light is the bridge's and a
 *  locked piece stays, so an empty patch means nothing here can go. The followed screen among them, a monitor that is
 *  left after all of them takes over. */
export function removeGroup(config: RoomMapConfig, ids: Iterable<string>, ctx: RoomObjectContext): Partial<RoomMapConfig> {
  let patch: Partial<RoomMapConfig> = {};
  for (const id of ids) {
    const ref = parseObjectId(id);
    const adapter = ref ? roomObjectAdapter(ref) : null;
    const now = { ...config, ...patch };
    if (!ref || !adapter?.remove || adapter.isLocked(now, ref, ctx)) continue;
    patch = { ...patch, ...adapter.remove(now, ref) };
  }
  return takenOver(config, patch);
}
