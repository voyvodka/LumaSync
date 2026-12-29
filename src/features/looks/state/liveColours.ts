// The colour each light has now, painted straight into its picture: a frame never renders a list.
import { useEffect } from "react";

import type { RoomColours } from "@/features/room-view/model/roomLightsFrame";
import { useRoomLights } from "@/features/room-view/state/useRoomLights";
import { useWindowPresence } from "@/features/shell/windowVisibility";
import { HUE_LIGHT_ID } from "@/shared/contracts/lights";

/** A light's id, or `lamps:` and the numbers of a Hue lamp's channels. */
export type ColourOf = string;
export const lampColourOf = (channelIds: readonly number[]): ColourOf => `lamps:${channelIds.join()}`;

type Paint = (colour: string | null) => void;
const pictures = new Map<Paint, ColourOf>();
const readers = new Set<(colours: RoomColours | null) => void>();
let now: RoomColours | null = null;

function mean(colours: Iterable<Uint8Array>): string | null {
  const sum = [0, 0, 0];
  let count = 0;
  for (const bytes of colours) {
    for (let i = 0; i + 2 < bytes.length; i += 3) {
      for (const at of [0, 1, 2]) sum[at]! += bytes[i + at]!;
      count += 1;
    }
  }
  return count === 0 ? null : `rgb(${sum.map((all) => Math.round(all / count)).join(" ")})`;
}

function colourOf(id: ColourOf): string | null {
  if (now === null) return null;
  if (id === HUE_LIGHT_ID) return mean(now.lamps.values());
  const { lamps, strips } = now;
  if (id.startsWith("lamps:")) return mean(id.slice(6).split(",").flatMap((channel) => lamps.get(Number(channel)) ?? []));
  const strip = strips.get(id);
  return strip ? mean([strip]) : null;
}

export function paintsColour(id: ColourOf, paint: Paint): () => void {
  pictures.set(paint, id);
  paint(colourOf(id));
  return () => void pictures.delete(paint);
}

/** The same colours for what a page shows beside its list: a feed of its own would end the list's. */
export function listenToList(read: (colours: RoomColours | null) => void): () => void {
  readers.add(read);
  if (now) read(now);
  return () => void readers.delete(read);
}

/** Asks for the colours while a list of lights is on screen. One list at a time has them, as Rust sends them to one. */
export function useListColours(isShown: boolean): void {
  const isSeen = useWindowPresence() === "visible";
  const { listen } = useRoomLights(isShown && isSeen, true);
  useEffect(() => {
    const stop = listen((colours) => {
      now = colours;
      for (const [paint, id] of pictures) paint(colourOf(id));
      for (const read of readers) read(now);
    });
    return () => {
      stop();
      now = null;
    };
  }, [listen]);
}
