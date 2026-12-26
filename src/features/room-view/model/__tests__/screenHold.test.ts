import { describe, expect, it } from "vitest";

import { EVERY_ROOM } from "@/features/room-map/model/__tests__/fixtures/showroom";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig, SCREEN_STYLES_OF, type ScreenStyle, type TvAnchorPlacement } from "@/shared/contracts/roomMap";

import { armPost, screenHold, screenStyleUnseen } from "../screenHold";

const dims = { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 };
const desk = (over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id: "desk", type: "table", variant: "desk", x: 1.5, y: 0, width: 1.6, height: 0.7, rotation: 0, ...over });
const room = (tv: Partial<TvAnchorPlacement>, furniture: FurniturePlacement[] = []): RoomMapConfig => ({
  ...DEFAULT_ROOM_MAP,
  dimensions: dims,
  tvAnchor: { x: 1.9, y: 0.05, width: 1.2, height: 0.08, ...tv },
  furniture,
});
const monitor = (over: Partial<TvAnchorPlacement> = {}) => ({ x: 1.95, width: 0.7, screenKind: "monitor" as const, ...over });

describe("screenHold", () => {
  it("shows a picked style in every room with a screen, or says it cannot", () => {
    for (const template of EVERY_ROOM) {
      const config = template.config();
      const own = screenHold(config);
      if (!own || !config.tvAnchor) continue;
      for (const style of SCREEN_STYLES_OF[own.kind].slice(1) as ScreenStyle[]) {
        const picked = screenHold({ ...config, tvAnchor: { ...config.tvAnchor, screenStyle: style } })!;
        expect(picked.by === (style.startsWith("twoArms") ? "pole" : style) || picked.style === "frame" || screenStyleUnseen(picked) !== null, `${template.id} ${style}`).toBe(true);
        expect([picked.mount, picked.x, picked.y, picked.width, picked.height, picked.support]).toEqual([own.mount, own.x, own.y, own.width, own.height, own.support]);
      }
    }
  });

  // A TV over its unit mostly hangs a hand or two above it, past what its two feet reach.
  it("stands a TV on a picked plate where its own feet would have left it hanging", () => {
    const at = { mountHeightMeters: 1.0 };
    expect(screenHold(room(at))!.by).toBe("wall");
    expect(screenHold(room({ ...at, screenStyle: "plate" }))!.by).toBe("plate");
    const high = screenHold(room({ mountHeightMeters: 1.6, screenStyle: "plate" }))!;
    expect(high.by).toBe("wall");
    expect(screenStyleUnseen(high)).toBe("lower");
  });

  it("hangs a framed TV by a wall, and stands it out in the room as any TV", () => {
    expect(screenHold(room({ mountHeightMeters: 0.86, screenStyle: "frame" }))!.by).toBe("wall");
    expect(screenHold(room({ mountHeightMeters: 0.86 }))!.by).toBe("feet");
    expect(screenHold(room({ y: 1.5, mountHeightMeters: 0.86, screenStyle: "frame" }))!.by).toBe("feet");
  });

  it("needs a desk for an arm, and holds the monitor by it at any height over one", () => {
    expect(screenHold(room(monitor({ screenStyle: "arm", mountHeightMeters: 1.5 }), [desk()]))!.by).toBe("arm");
    const bare = screenHold(room(monitor({ screenStyle: "arm", mountHeightMeters: 1.5 })))!;
    expect(bare.by).toBe("wall");
    expect(screenStyleUnseen(bare)).toBe("desk");
  });

  it("reads one stored style by the kind the screen is now", () => {
    expect(screenHold(room({ screenStyle: "arm" }))!.style).toBe("feet");
    expect(screenHold(room(monitor({ screenStyle: "plate" }), [desk()]))!.by).toBe("column");
  });

  it("reads the screen as if it named no style when asked to", () => {
    const config = room(monitor({ screenStyle: "arm" }), [desk()]);
    expect(screenHold(config, undefined, true)).toEqual({ ...screenHold({ ...config, tvAnchor: { ...config.tvAnchor!, screenStyle: undefined } })! });
  });
});

describe("armPost", () => {
  const post = (tv: Partial<TvAnchorPlacement>, on: FurniturePlacement) => armPost(screenHold(room(monitor({ screenStyle: "arm", ...tv }), [on]))!)!;

  it("clamps to the desk's edge behind the screen, to the right as seen from the front", () => {
    const { dx, dy, turn, clamped } = post({ y: 0.6 }, desk({ y: 0.5 }));
    expect(dx).toBeGreaterThan(0.1);
    expect(clamped).toBe(true);
    expect(turn).toBe(0);
    // The panel stands 14 cm in from the back, the post 3 cm.
    expect(dy).toBeCloseTo(-0.11);
  });

  it("goes to the left, then behind the screen, where the desk ends sooner", () => {
    expect(post({ x: 2.3 }, desk({ width: 1.2 })).dx).toBeLessThan(0);
    expect(post({ x: 1.95 }, desk({ x: 2.1, width: 0.4 })).dx).toBe(0);
  });

  it("goes through the top where the edge is out of an arm's reach", () => {
    const { dx, dy, clamped } = post({ y: 0.95 }, desk({ height: 1.4 }));
    expect(clamped).toBe(false);
    expect(Math.hypot(dx, dy)).toBeCloseTo(0.5);
  });

  it("finds the edge of a desk turned off a quarter, inside the top", () => {
    for (const rotation of [30, -30, 90, 180, 270]) {
      const on = desk({ x: 1.5, y: 1.5, rotation });
      const { dx, dy, turn } = post({ x: 1.95, y: 1.7 }, on);
      const at = { x: 1.95 + 0.35 + dx, y: 1.7 + 0.04 + dy };
      const a = (-rotation * Math.PI) / 180;
      const [ox, oy] = [at.x - 2.3, at.y - 1.85];
      const local = { x: Math.abs(ox * Math.cos(a) - oy * Math.sin(a)), y: Math.abs(ox * Math.sin(a) + oy * Math.cos(a)) };
      expect(local.x, `${rotation}`).toBeLessThanOrEqual(0.8 + 1e-6);
      expect(local.y, `${rotation}`).toBeLessThanOrEqual(0.35 + 1e-6);
      expect(((turn % 90) + 90) % 90).toBeCloseTo(((rotation % 90) + 90) % 90);
    }
  });
});
