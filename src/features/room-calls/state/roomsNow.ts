// The rooms and the lights as a call finds them: the lamps under the numbers the bridge has now, as the editor puts them
// before it lets anybody touch one.
import { readLightsInRooms } from "@/features/room-map/model/hueLightNumbers";
import type { RoomsNow } from "@/features/room-map/model/roomCopies";
import { normalizeRoomCopies } from "@/features/room-map/model/storedRooms";
import { readRoomsNow, type RoomsRead, takeLightsFromOutside } from "@/features/room-map/state/roomWriter";

import type { LightFacts } from "../model/things";
import { refuse } from "../model/wire";
import { readLightFacts } from "./lightFacts";

export interface Now extends RoomsRead {
  facts: LightFacts;
  /** The file has the lamps under other numbers, or not all of them. */
  isRenumbered: boolean;
}

/** `isForWrite`: something is going to be changed by what this says. */
export async function roomsNow(isForWrite = false): Promise<Now> {
  const { rooms, stored } = (await readRoomsNow()) ?? refuse("failed");
  const facts = await readLightFacts({ rooms, stored }, isForWrite);
  const write = facts.read && readLightsInRooms({ ...stored, roomMap: rooms.open, roomLayouts: rooms.layouts, roomCopies: rooms.copies }, facts.read);
  if (!write) return { rooms, stored, facts, isRenumbered: false };
  const numbered: RoomsNow = {
    layouts: write.roomLayouts ?? rooms.layouts,
    open: write.roomMap ?? rooms.open,
    copies: write.roomCopies === undefined ? rooms.copies : normalizeRoomCopies(write.roomCopies),
  };
  return { rooms: numbered, stored, facts, isRenumbered: true };
}

/** The rooms on file and on screen as `now` has them: no edit of anybody's, and before the one that comes. */
export async function numbersTaken({ facts, isRenumbered }: Now): Promise<void> {
  if (isRenumbered && facts.read && !(await takeLightsFromOutside(facts.read))) refuse("failed");
}
