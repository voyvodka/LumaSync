import { readRoomsNow, writeFromOutside } from "@/features/room-map/state/roomWriter";
import { segmentOf } from "@/features/room-map/model/hueLamps";
import type { HueFixture } from "@/shared/contracts/roomMap";

const WAIT_MS = 5000;

/** A Hue lamp's look is kept where it stands, in the open room: every zone of it says the same. */
export async function setHueLook(areaId: string | null, lamp: string, look: HueFixture | null): Promise<void> {
  const read = await readRoomsNow();
  if (!read) return;
  const said = await writeFromOutside({
    roomId: read.rooms.layouts.activeId,
    until: Date.now() + WAIT_MS,
    edit: ({ hueChannels }) => ({
      hueChannels: hueChannels.map((one) => {
        if (segmentOf(one)?.lamp !== `${areaId ?? ""}|${lamp}`) return one;
        const { fixture: _, ...rest } = one;
        return look === null ? rest : { ...rest, fixture: look };
      }),
    }),
  });
  if (said !== "written") console.error(`[LumaSync] what the lamp is was not kept: ${said}`);
}
