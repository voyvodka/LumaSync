import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { FURNITURE_CATALOGUE, type FurnitureType, type RoomCorner, resolveRoomFootprint } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { anchorWallItem, doorSwing } from "../roomStructures";
import { ROOM_TEMPLATES } from "../roomTemplates";
import { templateFacts } from "../templateFacts";
import { EVERY_ROOM, SHOWROOM } from "./fixtures/showroom";

const EPS = 1e-6;

function inside(p: RoomCorner, outline: RoomCorner[]): boolean {
  let hit = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[i]!;
    const b = outline[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

// Sampled a little in from each edge, so a box flush with a wall still reads as inside.
function boxInside(x: number, y: number, w: number, h: number, outline: RoomCorner[]): boolean {
  const steps = 6;
  for (let i = 0; i <= steps; i++) {
    for (let j = 0; j <= steps; j++) {
      const p = { x: x + 0.01 + ((w - 0.02) * i) / steps, y: y + 0.01 + ((h - 0.02) * j) / steps };
      if (!inside(p, outline)) return false;
    }
  }
  return true;
}

function onAWall(p: RoomCorner, outline: RoomCorner[]): boolean {
  return outline.some((a, i) => {
    const b = outline[(i + 1) % outline.length]!;
    const alongX = Math.abs(a.y - b.y) < EPS;
    return alongX
      ? Math.abs(p.y - a.y) < EPS && p.x > Math.min(a.x, b.x) && p.x < Math.max(a.x, b.x)
      : Math.abs(p.x - a.x) < EPS && p.y > Math.min(a.y, b.y) && p.y < Math.max(a.y, b.y);
  });
}

describe.each(EVERY_ROOM.filter((template) => template.id !== "empty").map((template) => [template.id, template.config(), template.hueSpots ?? []] as const))(
  "the %s template",
  (_id, config, spots) => {
    const outline = resolveRoomFootprint(config);

    it("suggests Hue spots inside the room and under its ceiling", () => {
      for (const spot of spots) {
        expect(inside(spot, outline), JSON.stringify(spot)).toBe(true);
        expect(spot.heightMeters).toBeGreaterThan(0);
        expect(spot.heightMeters).toBeLessThanOrEqual(config.dimensions.heightMeters);
      }
    });

    // A name stored in the language the template was laid out in stayed in it after a switch.
    it("names nothing, so each piece is called by its model in the app's language", () => {
      expect(config.furniture.filter((f) => f.label !== undefined).map((f) => f.id)).toEqual([]);
      expect((config.structures ?? []).filter((s) => s.label !== undefined).map((s) => s.id)).toEqual([]);
    });

    it("stands every piece, the screen and the strips inside its walls", () => {
      for (const f of config.furniture) expect(boxInside(f.x, f.y, f.width, f.height, outline), f.id).toBe(true);
      if (config.tvAnchor) expect(boxInside(config.tvAnchor.x, config.tvAnchor.y, config.tvAnchor.width, config.tvAnchor.height, outline)).toBe(true);
      for (const s of config.usbStrips) {
        expect(inside({ x: s.startX, y: s.startY }, outline), s.stripId).toBe(true);
        expect(inside({ x: s.endX, y: s.endY }, outline), s.stripId).toBe(true);
      }
    });

    it("keeps its pieces apart, a rug aside", () => {
      // A corner desk by its two arms: its chair stands between them.
      const solid = config.furniture.filter((f) => f.type !== "rug").flatMap(coveredPieces);
      for (const [i, a] of solid.entries()) {
        for (const b of solid.slice(i + 1)) {
          if (a.id === b.id) continue;
          const overlap = a.x < b.x + b.width - EPS && b.x < a.x + a.width - EPS && a.y < b.y + b.height - EPS && b.y < a.y + a.height - EPS;
          expect(overlap, `${a.id} × ${b.id}`).toBe(false);
        }
      }
    });

    it("sets its windows and doors in a wall and hangs its lights inside", () => {
      for (const s of config.structures ?? []) {
        if (s.kind === "window" || s.kind === "door") expect(onAWall(s, outline), s.id).toBe(true);
        if (s.kind === "light") expect(inside(s, outline), s.id).toBe(true);
      }
    });

    // The cards draw each door's swing, and the studio's only door opened across its bed.
    it("opens no door over a piece", () => {
      const solid = config.furniture.filter((f) => f.type !== "rug").flatMap(coveredPieces);
      for (const door of resolveRoomStructures(config).filter((s) => s.kind === "door")) {
        const anchor = anchorWallItem(door, config)!;
        const { hinge, jamb, leafEnd } = doorSwing(door, anchor);
        const [x0, x1] = [Math.min(jamb.x, leafEnd.x), Math.max(jamb.x, leafEnd.x)];
        const [y0, y1] = [Math.min(jamb.y, leafEnd.y), Math.max(jamb.y, leafEnd.y)];
        const hit = solid.filter((f) => {
          if (f.x >= x1 - EPS || f.x + f.width <= x0 + EPS || f.y >= y1 - EPS || f.y + f.height <= y0 + EPS) return false;
          const near = { x: Math.min(Math.max(hinge.x, f.x), f.x + f.width), y: Math.min(Math.max(hinge.y, f.y), f.y + f.height) };
          return Math.hypot(near.x - hinge.x, near.y - hinge.y) < anchor.width - EPS;
        });
        expect(hit.map((f) => f.id), door.id).toEqual([]);
      }
    });

    it("lights its screen with its own strip", () => {
      const bound = config.tvAnchor?.backlightStripId;
      if (bound) expect(config.usbStrips.map((s) => s.stripId)).toContain(bound);
    });
  },
);

it("draws the studio flat as an L", () => {
  const studio = ROOM_TEMPLATES.find((template) => template.id === "studio")!.config();
  expect(resolveRoomFootprint(studio)).toHaveLength(6);
});

it("sets up the L desk as one corner desk, not two pushed together", () => {
  const { furniture } = ROOM_TEMPLATES.find((t) => t.id === "ldesk")!.config();
  expect(furniture.filter((f) => f.variant === "desk")).toEqual([expect.objectContaining({ id: "desk-main", deskShape: "cornerLeft", width: 2, height: 1.4 })]);
});

it("offers six rooms to start from and the blank one last, and not the shop floor of everything", () => {
  expect(ROOM_TEMPLATES.map((template) => template.id)).toEqual(["tv55", "ldesk", "bedroom", "gaming", "fullroom", "studio", "empty"]);
});

it("lays out every type in every model it takes in the showroom", () => {
  const room = SHOWROOM.config();
  const shown = new Set(room.furniture.map((f) => `${f.type}:${f.variant ?? ""}`));
  for (const [type, { variants }] of Object.entries(FURNITURE_CATALOGUE) as Array<[FurnitureType, { variants: readonly string[] }]>) {
    if (variants.length === 0) expect(shown.has(`${type}:`), type).toBe(true);
    for (const variant of variants) expect(shown.has(`${type}:${variant}`), `${type}:${variant}`).toBe(true);
  }
});

it("lays the showroom's pieces inside the room and clear of the rest, each under an id of its own", () => {
  const room = SHOWROOM.config();
  // The dining chair and the dining table shared an id, so picking one selected both.
  const ids = room.furniture.map((f) => f.id);
  expect(new Set(ids).size).toBe(ids.length);
  const { widthMeters, depthMeters } = room.dimensions;
  const standing = room.furniture.filter((f) => f.type !== "rug");
  for (const f of room.furniture) {
    expect(f.x >= 0 && f.y >= 0 && f.x + f.width <= widthMeters && f.y + f.height <= depthMeters, f.id).toBe(true);
  }
  for (const a of standing) {
    for (const b of standing) {
      if (a === b) continue;
      const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
      expect(apart, `${a.id} overlaps ${b.id}`).toBe(true);
    }
  }
});

it("turns every showroom piece backed onto a wall to face the room", () => {
  const room = SHOWROOM.config();
  const { depthMeters } = room.dimensions;
  for (const f of room.furniture) {
    if (f.y <= 0.05) expect(f.rotation, f.id).toBe(180);
    if (f.y + f.height >= depthMeters - 0.05) expect(f.rotation ?? 0, f.id).toBe(0);
  }
});

it("shows desks of other shapes, on other legs, in the Showroom, each piece under an id of its own", () => {
  const { furniture } = SHOWROOM.config();
  expect(furniture.filter((f) => f.variant === "desk").map((f) => [f.deskShape, f.deskLegs])).toEqual([[undefined, undefined], ["curved", "lift"], ["cornerRight", "drawers"]]);
  expect(new Set(furniture.map((f) => f.id)).size).toBe(furniture.length);
});

describe("templateFacts", () => {
  const tt = ((key: string, values: Record<string, unknown>) => `${key} ${JSON.stringify(values)}`) as unknown as TFunction;

  it("gives the room's floor and its screen's diagonal in inches", () => {
    const living = ROOM_TEMPLATES.find((template) => template.id === "tv55")!.config();
    expect(templateFacts(living, tt, "en")).toBe('roomMap:templates.factsScreen {"w":"4.4","d":"3.8","inch":55}');
  });

  it("reads an ultrawide by its own aspect, and writes a Turkish decimal comma", () => {
    const gaming = ROOM_TEMPLATES.find((template) => template.id === "gaming")!.config();
    expect(templateFacts(gaming, tt, "tr")).toBe('roomMap:templates.factsScreen {"w":"3,6","d":"3,2","inch":34}');
  });

  it("gives only the floor when there is no screen", () => {
    const blank = ROOM_TEMPLATES.find((template) => template.id === "empty")!.config();
    expect(templateFacts(blank, tt, "en")).toMatch(/^roomMap:templates\.facts \{/);
  });
});
