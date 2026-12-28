import { useEffect, useState } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import { LIGHT_AREA_STATUS, type LightArea, type LightAreaAsk } from "@/shared/contracts/lightAreas";

import { readLightAreas } from "../lightAreasApi";

const KNOWN: ReadonlySet<string> = new Set([LIGHT_AREA_STATUS.READ, LIGHT_AREA_STATUS.NO_ROOM]);

export interface LightAreas {
  /** By the bridge's channel id. None where the saved room cannot be read: the lights go by where the bridge has them. */
  byChannel: ReadonlyMap<number, LightArea>;
  aspect: number;
  /** How much of a light the area is that a hand has set. */
  shareByHand: number;
}

/** Where each light of the area looks, read anew with every change of the room or the followed screen. `null` until
 *  it is known. */
export function useLightAreas(areaId: string | undefined, lights: LightAreaAsk[]): LightAreas | null {
  const [areas, setAreas] = useState<LightAreas | null>(null);

  useEffect(() => {
    if (areaId === undefined || lights.length === 0) return;
    let asked = 0;
    let alive = true;
    const read = () => {
      asked += 1;
      const mine = asked;
      void readLightAreas({ areaId, lights }).then((answer) => {
        if (!alive || mine !== asked) return;
        setAreas(answer && KNOWN.has(answer.status.code) ? { byChannel: new Map(answer.areas.map((area) => [area.channelId, area])), aspect: answer.aspect, shareByHand: answer.shareByHand } : null);
      });
    };
    read();
    const stop = shellStore.onSaved((saved) => {
      if ("roomMap" in saved || "selectedDisplayId" in saved) read();
    });
    return () => {
      alive = false;
      stop();
      setAreas(null);
    };
  }, [areaId, lights]);

  return areas;
}
