import { describe, expect, it } from "vitest";

import { classifyFurniture } from "@/features/room-view/model/furnitureModel";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, type HueChannelPlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";

import type { NewPiece } from "../furnitureKinds";
import { hueToPlanMetres } from "../hueChannelPosition";
import { lightsOnSpots } from "../hueSpots";
import { placeComputer, placeSpeakers } from "../placeExtras";
import { ROOM_TEMPLATES } from "../roomTemplates";

const template = (id: string): RoomMapConfig => {
  const { config, hueSpots = [] } = ROOM_TEMPLATES.find((t) => t.id === id)!;
  const hueChannels = hueSpots.map((_, channelIndex): HueChannelPlacement => ({ channelIndex, x: 0, y: 0, z: 0, entertainmentAreaId: "a" }));
  return lightsOnSpots({ ...config(), hueChannels }, hueSpots, "a");
};
const added = (config: RoomMapConfig, pieces: NewPiece[]) => {
  const furniture = pieces.map((piece, i): FurniturePlacement => ({ ...piece, id: `new-${i}` }));
  const models = classifyFurniture({ ...config, furniture: [...config.furniture, ...furniture] });
  return furniture.map((item) => ({ item, model: models.get(item.id)! }));
};
const middle = (item: NewPiece) => ({ x: item.x + item.width / 2, y: item.y + item.height / 2 });

describe("placeSpeakers", () => {
  it("puts one on each side of the screen, on the top it stands over, facing the room", () => {
    for (const id of ["ldesk", "gaming"]) {
      const config = template(id);
      const tv = config.tvAnchor!;
      const pair = added(config, placeSpeakers(config));
      expect(pair, id).toHaveLength(2);
      for (const { item, model } of pair) {
        expect(model, id).toMatchObject({ kind: "speaker", base: 0.755 });
        expect(item.rotation).toBe(180);
      }
      const [left, right] = pair.map(({ item }) => middle(item).x);
      expect(left).toBeLessThan(tv.x);
      expect(right).toBeGreaterThan(tv.x + tv.width);
    }
  });

  // In every template the first two lights flank the screen, where a speaker would have stood inside them.
  it("keeps clear of the lights beside the screen, and of every other piece", () => {
    for (const { id } of ROOM_TEMPLATES) {
      const config = template(id);
      for (const { item, model } of added(config, placeSpeakers(config))) {
        if (model.kind !== "speaker") throw new Error(id);
        const { widthMeters, depthMeters, heightMeters } = config.dimensions;
        for (const ch of config.hueChannels) {
          const at = hueToPlanMetres(ch, widthMeters, depthMeters);
          const height = ((ch.z + 1) / 2) * heightMeters;
          const inside = Math.abs(at.x - middle(item).x) < item.width / 2 && Math.abs(at.y - middle(item).y) < item.height / 2;
          expect(inside && height > model.base && height < model.base + 0.27, `${id} light ${ch.channelIndex}`).toBe(false);
        }
        for (const f of config.furniture) {
          if (f.type === "rug" || model.on === `furniture-${f.id}`) continue;
          const apart = f.x + f.width <= item.x + 1e-6 || item.x + item.width <= f.x + 1e-6 || f.y + f.height <= item.y + 1e-6 || item.y + item.height <= f.y + 1e-6;
          expect(apart || (f.rotation ?? 0) % 180 !== 0, `${id} ${f.id}`).toBe(true);
        }
      }
    }
  });

  // Each side found its own place, and a light on one of them slid that speaker out alone.
  it("stands the two alike: as far out, and as far from the wall", () => {
    for (const id of ["ldesk", "gaming"]) {
      const config = template(id);
      const [left, right] = placeSpeakers(config).map(middle);
      const screen = config.tvAnchor!.x + config.tvAnchor!.width / 2;
      expect(screen - left!.x, id).toBeCloseTo(right!.x - screen, 2);
      expect(left!.y, id).toBeCloseTo(right!.y, 3);
      expect(screen - left!.x - config.tvAnchor!.width / 2, id).toBeLessThan(0.3);
    }
  });

  it("still puts one on each side where no two places match", () => {
    const pair = placeSpeakers({
      ...DEFAULT_ROOM_MAP,
      furniture: [
        { id: "desk", type: "table", variant: "desk", x: 1.5, y: 0, width: 1.6, height: 0.7 },
        { id: "shelf", type: "storage", variant: "bookshelf", x: 2.4, y: 0, width: 0.15, height: 0.6 },
      ],
      tvAnchor: { x: 1.8, y: 0.12, width: 0.6, height: 0.05, screenKind: "monitor" },
    }).map(middle);
    expect(pair).toHaveLength(2);
    expect(pair[1]!.x - 2.4).toBeGreaterThan(1.8 - pair[0]!.x);
  });

  it("does not put a second pair inside the first", () => {
    const config = template("ldesk");
    const first = added(config, placeSpeakers(config)).map(({ item }) => item);
    const again = placeSpeakers({ ...config, furniture: [...config.furniture, ...first] });
    for (const a of again) for (const b of first) expect(Math.abs(a.x - b.x) >= 0.17 - 1e-6 || Math.abs(a.y - b.y) >= 0.2 - 1e-6).toBe(true);
  });

  it("adds one on the floor in a room with no screen", () => {
    const pieces = placeSpeakers(DEFAULT_ROOM_MAP);
    expect(pieces).toHaveLength(1);
    expect(middle(pieces[0]!).x).toBeCloseTo(DEFAULT_ROOM_MAP.dimensions.widthMeters / 2, 0);
  });
});

describe("placeComputer", () => {
  const desk = (over: Partial<FurniturePlacement> = {}): RoomMapConfig => ({
    ...DEFAULT_ROOM_MAP,
    furniture: [{ id: "desk", type: "table", variant: "desk", x: 1.5, y: 0, width: 1.6, height: 0.7, ...over }],
    tvAnchor: { x: 2, y: 0.12, width: 0.6, height: 0.05, screenKind: "monitor" },
  });

  it("puts it under the right end of the screen's desk, whichever way that is turned", () => {
    for (const rotation of [0, 180]) {
      const config = desk({ rotation });
      const [{ item, model }] = added(config, [placeComputer(config)]) as [ReturnType<typeof added>[number]];
      expect(model).toEqual({ kind: "computer", base: 0, on: null, under: "furniture-desk" });
      expect(middle(item).x).toBeCloseTo(2.85);
      expect(item.rotation).toBe(180);
    }
  });

  it("goes under the left end where the right is taken, and on the floor where both are or there is no desk", () => {
    const config = desk();
    const drawers = (x: number) => ({ id: `d${x}`, type: "storage" as const, variant: "nightstand" as const, x, y: 0.1, width: 0.4, height: 0.4, topMeters: 0.5 });
    const right = { ...config, furniture: [...config.furniture, drawers(2.6)] };
    expect(middle(placeComputer(right)).x).toBeCloseTo(1.75);
    const both = { ...right, furniture: [...right.furniture, drawers(1.6)] };
    for (const room of [both, DEFAULT_ROOM_MAP]) expect(added(room, [placeComputer(room)])[0]!.model).toEqual({ kind: "computer", base: 0, on: null, under: null });
  });

  it("goes to the end the desk's chest leaves free, and at a wing to its inner edge", () => {
    expect(middle(placeComputer(desk({ deskLegs: "drawers" }))).x).toBeCloseTo(1.75);
    const config = desk({ height: 1.4, deskShape: "cornerRight" });
    const [{ item, model }] = added(config, [placeComputer(config)]) as [ReturnType<typeof added>[number]];
    expect(model).toMatchObject({ under: "furniture-desk" });
    // The wing is 0.576 m wide, its inner edge at 2.524; under the run, not out in the open corner.
    expect(middle(item).x).toBeCloseTo(2.6);
    expect(middle(item).y).toBeCloseTo(0.35);
  });

  it("clears the board that closes the back of a desk on the wall", () => {
    const at = placeComputer(desk({ height: 0.5, deskLegs: "wall" }));
    expect(at.y).toBeGreaterThanOrEqual(0.05);
  });
});
