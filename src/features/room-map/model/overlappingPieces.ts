import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import { bodiesOf, sharedBy } from "./roomGroups";

type Pieces = Pick<RoomMapConfig, "furniture" | "tvAnchor">;

const OVERLAP_M = 0.05;

function overlapping(room: Pieces): [string, string][] {
  const pieces = bodiesOf(room).filter(({ rug }) => !rug);
  return pieces.flatMap((a, i) => pieces.slice(i + 1).flatMap((b) => (sharedBy(a, b) > OVERLAP_M ? [[a.id, b.id] as [string, string]] : [])));
}

/** The pieces that lie more than 5 cm over one they were clear of before, rugs aside. */
export function newlyOverlapping(before: Pieces, after: Pieces): string[] {
  const lay = new Set(overlapping(before).map((pair) => pair.join()));
  return [...new Set(overlapping(after).filter((pair) => !lay.has(pair.join())).flat())];
}
