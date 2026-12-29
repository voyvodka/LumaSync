import { segmentOf } from "@/features/room-map/model/hueLamps";
import { editByHand, readRoomsNow } from "@/features/room-map/state/roomWriter";
import type { HueFixture } from "@/shared/contracts/roomMap";

/** A Hue lamp's look is kept where it stands, in the open room: every zone of it says the same. `false`: it was not kept. */
export async function setHueLook(areaId: string | null, lamp: string, look: HueFixture | null): Promise<boolean> {
  const read = await readRoomsNow();
  if (!read) return false;
  const isKept = await editByHand(read.rooms.layouts.activeId, ({ hueChannels }) => ({
    hueChannels: hueChannels.map((one) => {
      if (segmentOf(one)?.lamp !== `${areaId ?? ""}|${lamp}`) return one;
      const { fixture: _, ...rest } = one;
      return look === null ? rest : { ...rest, fixture: look };
    }),
  }));
  if (!isKept) console.error("[LumaSync] what the lamp is was not kept");
  return isKept;
}
