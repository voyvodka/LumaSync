/**
 * The way back from changes made outside the editor: each room as it was before the first of them, and the
 * rooms they removed. Stored in `ShellState.roomCopies`, written by the room's writer alone. The lights never
 * follow a copy. Rust walks them for the image paths its startup prune must keep and for a Hue area whose id
 * changes (`kept_rooms` in `shell_state.rs`). A schema step that changes the shape of a room changes it in
 * these too (`migration.roomCopies.test.ts`). See docs/architecture/room-map.md.
 */

import type { RoomMapConfig } from "./roomMap";
import type { StoredRoomNumber } from "./roomLayouts";

/** Past this a removal from outside is refused: none is ever pushed out by a later one. */
export const REMOVED_ROOMS_MAX = 6;

export interface StoredRoomCopy {
  config: RoomMapConfig;
  /** When it was copied, by `Date.now()`. */
  at: number;
  /** `roomVersion` of the room as the last change from outside left it: another by now, and it was edited since. */
  left: string;
}

export interface StoredChangedRoom extends StoredRoomCopy {
  roomId: string;
}

export interface StoredRemovedRoom {
  id: string;
  name?: string;
  /** Always there for a room without a typed name, whose name it is part of. */
  number?: StoredRoomNumber;
  /** Where it stood in the list. */
  place: number;
  config: RoomMapConfig;
  /** When it was removed, by `Date.now()`. */
  at: number;
  /** Its own copy, which comes back with it. */
  before?: StoredRoomCopy;
}

export interface StoredRoomCopies {
  /** At most one for a room. */
  changed: StoredChangedRoom[];
  /** In the order they were removed. */
  removed: StoredRemovedRoom[];
}
