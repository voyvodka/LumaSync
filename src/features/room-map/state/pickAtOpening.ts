import { useEffect } from "react";

import type { HueChannelPlacement } from "@/shared/contracts/roomMap";

import { hueChannelObjectId } from "../model/objectId";

interface Lamp {
  areaId: string;
  /** Of one of its zones, by the bridge's number. */
  channelId: number;
}

let wanted: Lamp | null = null;

/** The room opens next with this lamp picked. */
export function pickAtOpening(lamp: Lamp): void {
  wanted = lamp;
}

/** Picks the lamp another page opened the room for, once the room is read. */
export function usePickAtOpening(isRead: boolean, lights: readonly HueChannelPlacement[], select: (id: string) => void): void {
  useEffect(() => {
    if (!isRead || wanted === null) return;
    const { areaId, channelId } = wanted;
    const light = lights.find((one) => one.entertainmentAreaId === areaId && one.channelId === channelId);
    if (!light) return;
    wanted = null;
    select(hueChannelObjectId(light.channelIndex));
  }, [isRead, lights, select]);
}
