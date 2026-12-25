import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { atGap, type PieceGap, pieceGaps } from "../pieceGaps";

const SOFA: FurniturePlacement = { id: "sofa", type: "sofa", x: 2, y: 2, width: 1, height: 1 };
const TABLE: FurniturePlacement = { id: "t", type: "table", x: 0.5, y: 2.2, width: 0.5, height: 0.5 };
const room = (over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, tvAnchor: undefined, furniture: [SOFA], ...over });
const boxOf = (f: FurniturePlacement) => ({ x: f.x, y: f.y, w: f.width, h: f.height, r: f.rotation ?? 0 });
const gaps = (config: RoomMapConfig, piece = SOFA) => new Map(pieceGaps(config, `furniture-${piece.id}`, boxOf(piece)).map((gap) => [gap.side, gap]));
const metres = (config: RoomMapConfig, piece = SOFA) => Object.fromEntries([...gaps(config, piece)].map(([side, gap]) => [side, Math.round(gap.metres * 100) / 100]));

describe("pieceGaps", () => {
  it("measures to the four walls", () => {
    expect(metres(room())).toEqual({ left: 2, right: 2, top: 2, bottom: 1 });
  });

  it("measures to the piece on the way there, and says which", () => {
    const left = gaps(room({ furniture: [SOFA, TABLE] })).get("left")!;
    expect([left.metres, left.to]).toEqual([expect.closeTo(1), "furniture-t"]);
    // Drawn level across, where the two face each other.
    expect(left.from.y).toBe(left.until.y);
    expect([left.from.x, left.until.x]).toEqual([expect.closeTo(2), expect.closeTo(1)]);
    expect(left.from.y).toBeGreaterThanOrEqual(2.2);
  });

  it("goes past a rug, what it lies over and what only passes by", () => {
    const rug: FurniturePlacement = { id: "r", type: "rug", x: 0.2, y: 2, width: 1.5, height: 1 };
    const over: FurniturePlacement = { id: "o", type: "table", x: 2.2, y: 2.2, width: 0.4, height: 0.4 };
    const beside: FurniturePlacement = { ...TABLE, id: "b", y: 0.5 };
    expect(metres(room({ furniture: [SOFA, rug, over, beside] }))).toEqual({ left: 2, right: 2, top: 2, bottom: 1 });
    expect(metres(room({ furniture: [rug, TABLE] }), rug)).toMatchObject({ left: 0.2, right: 3.3 });
  });

  // Turned in the hand, it left them where the map has them, and stood 2 cm from its own monitor.
  it("goes past what stands on it, wherever the hand has the desk", () => {
    const desk: FurniturePlacement = { id: "d", type: "table", variant: "desk", x: 2, y: 2, width: 1.6, height: 0.7 };
    const speaker: FurniturePlacement = { id: "sp", type: "other", variant: "speaker", x: 2.05, y: 2.1, width: 0.17, height: 0.2 };
    expect(metres(room({ furniture: [desk, speaker] }), { ...desk, rotation: 90 })).toEqual({ left: 2.45, right: 1.85, top: 1.55, bottom: 0.85 });
  });

  it("measures from what a turned piece covers", () => {
    const turned = { ...SOFA, width: 2, height: 0.5, rotation: 90 };
    expect(metres(room({ furniture: [turned] }), turned)).toEqual({ left: 2.75, right: 1.75, top: 1.25, bottom: 0.75 });
  });

  it("measures to an inner wall of a shaped room, and to a column", () => {
    const outline = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 2 }, { x: 4, y: 2 }, { x: 4, y: 4 }, { x: 0, y: 4 }];
    expect(metres(room({ footprint: outline } as Partial<RoomMapConfig>))).toMatchObject({ right: 1 });
    const column = { id: "c", kind: "column" as const, x: 1, y: 2.5, width: 0.4, depth: 0.4 };
    expect(metres(room({ structures: [column] }))).toMatchObject({ left: 0.8 });
  });

  it("says nothing where it touches, nor behind a screen on its wall", () => {
    expect(metres(room({ furniture: [{ ...SOFA, x: 0 }] }), { ...SOFA, x: 0 })).not.toHaveProperty("left");
    const tv = { x: 1, y: 0.07, width: 1.4, height: 0.08 };
    expect(pieceGaps(room({ tvAnchor: tv }), "tv", { x: tv.x, y: tv.y, w: tv.width, h: tv.height, r: 0 }).map((gap) => gap.side)).toEqual(["left", "right", "bottom"]);
  });
});

describe("atGap", () => {
  const gap = (side: PieceGap["side"]): PieceGap => ({ side, metres: 1, to: null, from: { x: 0, y: 0 }, until: { x: 0, y: 0 } });
  it.each([
    ["left", { x: 1.4, y: 2 }],
    ["right", { x: 2.6, y: 2 }],
    ["top", { x: 2, y: 1.4 }],
    ["bottom", { x: 2, y: 2.6 }],
  ] as const)("moves it %s by what the number changed", (side, at) => {
    expect(atGap({ x: 2, y: 2 }, gap(side), 0.4)).toEqual(at);
  });
});
