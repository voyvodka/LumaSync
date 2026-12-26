import { describe, expect, it } from "vitest";

import { screenHold, standsIn } from "@/features/room-view/model/screenHold";
import { FOLLOWED } from "@/features/room-view/model/sharedStand";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig, type ScreenStyle } from "@/shared/contracts/roomMap";

import { followMonitor } from "../followedScreen";
import { standPicked, standSharedWith } from "../standEdit";

const monitor = (id: string, x: number, more: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id, type: "other", variant: "monitor", x, y: 0.2, width: 0.6, height: 0.2, rotation: 180, ...more });
const room = (...monitors: FurniturePlacement[]): RoomMapConfig => ({
  ...DEFAULT_ROOM_MAP,
  furniture: [{ id: "desk", type: "table", variant: "desk", x: 1, y: 0.1, width: 2, height: 0.8 }, ...monitors],
  tvAnchor: { x: 1.1, y: 0.27, width: 0.6, height: 0.05, screenKind: "monitor" },
});
const edited = (config: RoomMapConfig, patch: Partial<RoomMapConfig>): RoomMapConfig => ({ ...config, ...patch });

describe("a stand of two arms", () => {
  const both = edited(room(monitor("b", 1.75)), standPicked(room(monitor("b", 1.75)), FOLLOWED, "twoArms"));
  const shared = edited(both, standSharedWith(both, FOLLOWED, "b"));

  it("holds two monitors of a desk by one pole, which one of them draws", () => {
    const stands = standsIn(shared);
    expect(stands.get(FOLLOWED)).toMatchObject({ other: "b", draws: true, foot: false });
    expect(stands.get("b")).toMatchObject({ other: FOLLOWED, draws: false });
    expect(screenHold(shared)!.pole).toEqual(stands.get(FOLLOWED));
  });

  it("goes over to the foot whole, and is left with one arm when the other monitor leaves it", () => {
    const onFoot = edited(shared, standPicked(shared, "b", "twoArmsFoot"));
    expect(onFoot.tvAnchor!.screenStyle).toBe("twoArmsFoot");
    const left = edited(onFoot, standPicked(onFoot, "b", undefined));
    expect(standsIn(left).get(FOLLOWED)).toMatchObject({ other: null, foot: true });
    expect(standsIn(left).has("b")).toBe(false);
  });

  it("keeps a monitor's bend, tilt and stand with it when the lights go over to it", () => {
    const own = { screenStyle: "twoArms", screenCurve: "strong", screenTilt: 8 } as const;
    const before = edited(shared, { furniture: shared.furniture.map((f) => (f.id === "b" ? { ...f, ...own } : f)) });
    const after = edited(before, followMonitor(before, "b")!);
    expect(after.tvAnchor).toMatchObject(own);
    const piece = after.furniture.find((f) => f.id === "b")!;
    expect(piece.screenStyle).toBe("twoArms");
    expect(piece.screenCurve).toBeUndefined();
    expect(piece.screenTilt).toBeUndefined();
  });

  it("draws a stand it does not know as the kind's own and keeps it as stored", () => {
    const later = room(monitor("b", 1.75, { screenStyle: "later" as ScreenStyle }));
    expect(standsIn(later).size).toBe(0);
    expect(standPicked(later, FOLLOWED, "twoArms").furniture).toBeUndefined();
  });
});
