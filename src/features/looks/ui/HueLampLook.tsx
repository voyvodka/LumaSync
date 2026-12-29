import { useEffect, useMemo, useState } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import type { LampFamily } from "@/features/room-view/model/lampFamily";
import { type HueChannelPlacement, resolveHueFixture } from "@/shared/contracts/roomMap";

import { lampColourOf } from "../state/liveColours";
import { LookMark } from "./LookMark";
import { LookPicker } from "./LookPicker";

const NONE: readonly HueChannelPlacement[] = [];

/** The Hue lamps as the open room has them, which is where the user says what one is. */
export function useRoomLamps(): readonly HueChannelPlacement[] {
  const [lamps, setLamps] = useState(NONE);
  useEffect(() => {
    let isAlive = true;
    let isShown = false;
    const stop = shellStore.onSaved((saved) => {
      if (!("roomMap" in saved)) return;
      isShown = true;
      setLamps(saved.roomMap?.hueChannels ?? NONE);
    });
    shellStore.load().then(
      ({ roomMap }) => {
        if (isAlive && !isShown) setLamps(roomMap?.hueChannels ?? NONE);
      },
      (error: unknown) => console.error("[LumaSync] what the Hue lamps look like was not read:", error),
    );
    return () => {
      isAlive = false;
      stop();
    };
  }, []);
  return lamps;
}

interface HueLampLookProps {
  /** Its entertainment service, the front part of a `lightKey`. */
  service: string | null;
  /** What the bridge says it is. */
  said: LampFamily;
  areaId: string | null;
  /** Its channels as the bridge numbers them, for its colour. */
  channelIds: readonly number[];
  name: string;
  lamps: readonly HueChannelPlacement[];
}

/** A zone of that lamp and of no other. `segmentOf` says the same, and would bring the room's editing into the first page. */
const isZoneOf = ({ lightKey }: HueChannelPlacement, service: string) => lightKey?.startsWith(`${service}:`) === true && !lightKey.includes("+");

/** One Hue lamp's picture: the look it has in the room, else what the bridge says it is. A lamp the room does not have
 *  yet has nowhere to keep a pick. */
export function HueLampLook({ service, said, areaId, channelIds, name, lamps }: HueLampLookProps) {
  const own = useMemo(() => lamps.filter((one) => service !== null && one.entertainmentAreaId === areaId && isZoneOf(one, service)), [lamps, areaId, service]);
  const picked = own.map(resolveHueFixture).find((look) => look !== undefined) ?? null;
  const colour = channelIds.length > 0 ? lampColourOf(channelIds) : undefined;
  if (own.length === 0 || service === null) return <LookMark look={said} colour={colour} />;
  return (
    <LookPicker
      name={name}
      look={picked ?? said}
      colour={colour}
      picked={picked}
      said={said}
      onPick={async (look) => {
        try {
          const { setHueLook } = await import("../state/setHueLook");
          return await setHueLook(areaId, service, look);
        } catch (error) {
          console.error("[LumaSync] what the lamp is was not kept:", error);
          return false;
        }
      }}
    />
  );
}
