import { Box3, type BufferAttribute, type Color, type Vector4 } from "three";
import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig, type TvAnchorPlacement } from "@/shared/contracts/roomMap";

import { classifyFurniture, DESK_TOP } from "../../../model/furnitureModel";
import { buildScreen } from "../screen";

const dims = { widthMeters: 4, depthMeters: 4, heightMeters: 2.7 };
const desk = { id: "desk", type: "table" as const, variant: "desk" as const, x: 1, y: 0, width: 1.6, height: 0.7, rotation: 0, label: "Desk" };

function layoutOf(tv: TvAnchorPlacement, furniture: RoomMapConfig["furniture"] = [desk]) {
  const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: dims, tvAnchor: tv, furniture };
  const built = buildScreen(config, classifyFurniture(config));
  if (!built) throw new Error("no screen");
  const { centre, height } = built.layout;
  return { bottom: centre.y - height / 2, z: centre.z + dims.depthMeters / 2, centre };
}

describe("buildScreen — a monitor on a desk", () => {
  // At 40% of a 2.7 m room a 1.4 m monitor's foot sank under the desk top; a small one floated.
  it("stands a monitor with no height of its own on the desk, wide or small", () => {
    for (const width of [1.4, 0.6]) {
      const { bottom } = layoutOf({ x: 1.1, y: 0.05, width, height: 0.05 });
      expect(bottom).toBeGreaterThan(DESK_TOP);
      expect(bottom).toBeLessThan(DESK_TOP + 0.2);
    }
  });

  it("keeps a set height, but never through the desk top", () => {
    expect(layoutOf({ x: 1.1, y: 0.05, width: 0.6, height: 0.05, mountHeightMeters: 1.3 }).centre.y).toBeCloseTo(1.3);
    expect(layoutOf({ x: 1.1, y: 0.05, width: 1.4, height: 0.05, mountHeightMeters: 0.5 }).bottom).toBeGreaterThan(DESK_TOP);
  });

  it("stands the monitor on the top near its back, not over its edge", () => {
    const { z } = layoutOf({ x: 1.1, y: 0, width: 0.6, height: 0.05 });
    expect(z).toBeGreaterThan(desk.y + 0.1);
    expect(z).toBeLessThan(desk.y + desk.height / 2);
  });

  it("leaves a TV with no desk at the room's default height", () => {
    const { centre } = layoutOf({ x: 1.1, y: 0.05, width: 1.4, height: 0.05 }, []);
    expect(centre.y).toBeCloseTo(dims.heightMeters * 0.4);
  });
});

describe("buildScreen — the picture", () => {
  const build = () => {
    const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: dims, tvAnchor: { x: 1, y: 0.05, width: 1.4, height: 0.05 }, furniture: [] };
    return buildScreen(config, classifyFurniture(config))!;
  };
  /** What the shader draws from: its colours, and how far the picture, the film and the waves show. */
  const drawn = (built: ReturnType<typeof build>) => {
    const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: "", fragmentShader: "" };
    built.panel.material.onBeforeCompile(shader as never, null as never);
    const [picture, film, waves] = (shader.uniforms.lmShow!.value as Vector4).toArray();
    return { tones: (shader.uniforms.lmTone!.value as Color[]).map((c) => c.getHex()), picture: picture!, film: film!, waves: waves! };
  };

  it("shows the lamps' colours while a mode runs and the dark glass again once it stops", () => {
    const built = build();
    expect(drawn(built).picture).toBe(0);
    built.paint(0xff2000, 1);
    expect(drawn(built).picture).toBeGreaterThan(0.5);
    expect(drawn(built).tones).toEqual([0xff2000, 0xff2000, 0xff2000, 0xff2000]);
    built.paint(null, 1);
    expect(drawn(built).picture).toBe(0);
  });

  it("runs a palette across the picture and dims it with the mode's level", () => {
    const built = build();
    built.paint(0x00ff00, 1, [0xff0000, 0x00ff00, 0x0000ff]);
    const full = drawn(built);
    expect(full.waves).toBe(1);
    expect([full.tones[0], full.tones[3]]).toEqual([0xff0000, 0x0000ff]);
    built.paint(0x00ff00, 0.3, [0xff0000, 0x00ff00, 0x0000ff]);
    expect(drawn(built).picture).toBeLessThan(full.picture / 2);
  });

  it("shows a film for Ambilight alone, never over an effect's palette", () => {
    const built = build();
    built.paint(0xa99bff, 1, undefined, 1);
    expect(drawn(built)).toMatchObject({ film: 1, waves: 0 });
    built.paint(0xa99bff, 1, [0xff0000, 0x0000ff], 1);
    expect(drawn(built)).toMatchObject({ film: 0, waves: 1 });
  });
});

describe("buildScreen — what it stands on", () => {
  const partsOf = (tvAnchor: TvAnchorPlacement, furniture: RoomMapConfig["furniture"] = []) => {
    const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: dims, tvAnchor, furniture };
    const built = buildScreen(config, classifyFurniture(config))!;
    return built.parts.map((part) => new Box3().setFromBufferAttribute(part.geometry.getAttribute("position") as BufferAttribute));
  };
  const lowest = (boxes: Box3[]) => Math.min(...boxes.map((box) => box.min.y));

  it("holds a TV on the wall by a mount that reaches it, however far off it was set", () => {
    for (const y of [0.02, 0.3]) {
      const boxes = partsOf({ x: 1.3, y, width: 1.4, height: 0.08, mountHeightMeters: 1.5 });
      expect(boxes.some((box) => Math.abs(box.min.z + dims.depthMeters / 2) < 0.002 && box.min.y > 1.2)).toBe(true);
    }
  });

  it("stands a low TV on two feet that touch the floor", () => {
    const boxes = partsOf({ x: 1.3, y: 1, width: 1, height: 0.08, mountHeightMeters: 0.35 });
    const feet = boxes.filter((box) => Math.abs(box.min.y) < 0.006);
    expect(feet).toHaveLength(2);
    expect(feet[0]!.max.x).toBeLessThan(feet[1]!.min.x);
    expect(lowest(boxes)).toBeGreaterThan(-0.002);
  });

  // With no desk under it a monitor hung in the air.
  // A room's default height hangs a small TV lower than a sideboard's top: its feet stood on the
  // sideboard partway up the glass.
  it("gives no feet to a TV whose lower edge is under the top of what it stands over", () => {
    const sideboard = { id: "s", type: "storage" as const, variant: "sideboard" as const, x: 0.8, y: 0, width: 1.6, height: 0.45, label: "" };
    for (const y of [0.05, 0.35]) {
      const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: dims, tvAnchor: { x: 1.1, y, width: 1, height: 0.05, mountHeightMeters: 1 }, furniture: [sideboard] };
      const built = buildScreen(config, classifyFurniture(config))!;
      expect(built.parts.filter((part) => part.finish === "metal")).toEqual([]);
    }
  });

  // Past 3.6 m the bend was the root of a negative number, and the whole room's metal shared the mesh.
  it("bends a very wide monitor to points that are all numbers", () => {
    const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { ...dims, widthMeters: 6 }, tvAnchor: { x: 1, y: 0.4, width: 3.8, height: 0.05, screenKind: "monitor", screenAspect: "32:9" }, furniture: [] };
    const built = buildScreen(config, classifyFurniture(config))!;
    for (const geometry of [...built.parts.map((part) => part.geometry), built.panel.geometry]) {
      expect(Array.from(geometry.getAttribute("position").array).every(Number.isFinite)).toBe(true);
    }
  });

  it("keeps a wide monitor's foot clear of the keyboard on a shallow desk", () => {
    const shallow = { ...desk, height: 0.6 };
    const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: dims, tvAnchor: { x: 1.4, y: 0.1, width: 0.8, height: 0.05, screenKind: "monitor", screenAspect: "21:9" }, furniture: [shallow] };
    const built = buildScreen(config, classifyFurniture(config))!;
    const foot = built.parts.map((part) => new Box3().setFromBufferAttribute(part.geometry.getAttribute("position") as BufferAttribute)).filter((box) => box.max.y < DESK_TOP + 0.02);
    expect(foot).toHaveLength(2);
    const keyboard = -dims.depthMeters / 2 + shallow.height / 2 - 0.065;
    for (const box of foot) expect(box.max.z).toBeLessThan(keyboard);
  });

  it("gives a monitor out in the room a stand down to the floor", () => {
    const boxes = partsOf({ x: 1.6, y: 2, width: 0.7, height: 0.05, mountHeightMeters: 1.2, screenKind: "monitor" });
    expect(lowest(boxes)).toBeCloseTo(0, 2);
  });

  it("bends a monitor made that wide, and neither a TV nor a 16:9 one", () => {
    const depthOf = (extra: Partial<TvAnchorPlacement>) => {
      const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: dims, tvAnchor: { x: 1, y: 1, width: 0.9, height: 0.05, ...extra }, furniture: [] };
      const { panel } = buildScreen(config, new Map())!;
      const box = new Box3().setFromBufferAttribute(panel.geometry.getAttribute("position") as BufferAttribute);
      return box.max.z - box.min.z;
    };
    expect(depthOf({ screenKind: "monitor", screenAspect: "21:9" })).toBeGreaterThan(0.04);
    expect(depthOf({ screenKind: "monitor" })).toBe(0);
    expect(depthOf({ screenKind: "tv", screenAspect: "21:9" })).toBe(0);
  });
});

describe("buildScreen — the backlight", () => {
  const tv: TvAnchorPlacement = { x: 1.4, y: 0, width: 1.2, height: 0.1 };
  const behind = { stripId: "bl", startX: 1.4, startY: 0.1, endX: 2.6, endY: 0.1, ledCount: 40 };
  const across = { stripId: "far", startX: 0, startY: 3.5, endX: 1, endY: 3.5, ledCount: 60 };
  const backlit = (anchor: TvAnchorPlacement, usbStrips = [behind, across]) =>
    buildScreen({ ...DEFAULT_ROOM_MAP, dimensions: dims, tvAnchor: anchor, usbStrips }, new Map())?.layout.backlight !== null;

  it("lights a screen with a strip near it or bound to it, and none set to have none", () => {
    expect(backlit(tv)).toBe(true);
    expect(backlit(tv, [across])).toBe(false);
    expect(backlit({ ...tv, backlightStripId: "far" }, [across])).toBe(true);
    expect(backlit({ ...tv, backlightStripId: null })).toBe(false);
  });

  it("runs the glow as far as the strip does, round the edges it reaches", () => {
    const runOf = (startX: number, endX: number) => {
      const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: dims, tvAnchor: tv, usbStrips: [{ ...behind, startX, endX }] };
      const { from, to } = buildScreen(config, new Map())!.layout.backlight!;
      return [from, to];
    };
    expect(runOf(1.45, 2.55)).toEqual([0, 1]);
    const [from, to] = runOf(2.0, 2.6);
    expect(from).toBeCloseTo(0.5);
    expect(to).toBe(1);
  });

  it("lights no wall from a screen standing far out in the room", () => {
    const far = { ...tv, y: 2.4 };
    expect(backlit(far, [{ ...behind, startY: 2.5, endY: 2.5 }])).toBe(false);
  });
});
