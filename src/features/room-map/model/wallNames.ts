import type { TFunction } from "i18next";

import type { RoomCorner } from "@/shared/contracts/roomMap";

import { numberedNames } from "./numberedNames";

/** The room's walls by the side they are on, in the outline's own order; two on one side are told apart by number. */
export function wallNames(corners: readonly RoomCorner[], t: TFunction): string[] {
  const area = corners.reduce((sum, a, i) => sum + a.x * corners[(i + 1) % corners.length]!.y - corners[(i + 1) % corners.length]!.x * a.y, 0);
  const sides = corners.map((a, i) => {
    const b = corners[(i + 1) % corners.length]!;
    // Out of the room: to the left of the way the outline runs on the plan, or the right where it runs the other way.
    const [x, y] = [(b.y - a.y) * Math.sign(area), (a.x - b.x) * Math.sign(area)];
    const side = Math.abs(x) > Math.abs(y) ? (x > 0 ? "right" : "left") : y > 0 ? "bottom" : "top";
    return { id: String(i), side: t(`roomMap:shape.side.${side}`) };
  });
  const names = numberedNames(sides, ({ side }) => side);
  return sides.map(({ id }) => names.get(id)!);
}
