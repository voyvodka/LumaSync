import { Box3, type BufferAttribute, type Color, type Group, InstancedMesh, Matrix4, Vector3, type Vector4 } from "three";
import { describe, expect, it } from "vitest";

import type { ShapeTape } from "@/features/strips/model/stripShape";
import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import { DEFAULT_ROOM_MAP, type RoomMapConfig, type TvAnchorPlacement } from "@/shared/contracts/roomMap";

import { classifyFurniture, DESK_TOP } from "../../../model/furnitureModel";
import * as accents from "../accents";
import { createLiveColours } from "../liveColours";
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

  it("throws no light on the wall from a strip that cannot be lit, with the picture on as before", () => {
    const built = build();
    const lights = () => {
      const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: "", fragmentShader: "" };
      built.panel.material.onBeforeCompile(shader as never, null as never);
      return [(shader.uniforms.lmStrip!.value as Vector4).w, (shader.uniforms.lmShow!.value as Vector4).x];
    };
    built.paint(0xff2000, 1);
    const [, picture] = lights();
    expect(lights()).toEqual([1, picture]);
    built.paint(0xff2000, 1, undefined, 0, undefined, false);
    expect(lights()).toEqual([0, picture]);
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

describe("buildScreen — its strip's own colours", () => {
  const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: dims, furniture: [], tvAnchor: { x: 1, y: 0.05, width: 1.4, height: 0.05, backlightStripId: "s" }, usbStrips: [{ stripId: "s", startX: 1, startY: 0.02, endX: 2.4, endY: 0.02, ledCount: 60 }] };
  const LAYOUT: LedCalibrationConfig = { counts: { top: 8, right: 4, bottom: 8, left: 4 }, bottomMissing: 0, cornerOwnership: "horizontal", visualPreset: "subtle", startAnchor: "top-start", direction: "cw", totalLeds: 24 };
  /** Red at the level each of its LEDs has. */
  const lit = (level: (led: number) => number) => Uint8Array.from({ length: 72 }, (_, i) => (i % 3 === 0 ? level(i / 3) : 0));
  const RED = lit(() => 255);
  const open = () => {
    const row = createLiveColours(["s"]).row("s");
    const built = buildScreen(config, classifyFurniture(config), undefined, () => ({ layout: LAYOUT }), row)!;
    const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: "", fragmentShader: "" };
    built.panel.material.onBeforeCompile(shader as never, null as never);
    const now = () => ({
      own: shader.uniforms.lmOwnPicture!.value as number,
      folds: shader.uniforms.lmFolds?.value as number,
      film: (shader.uniforms.lmShow!.value as Vector4).y,
      picture: (shader.uniforms.lmShow!.value as Vector4).x,
      thrown: (shader.uniforms.lmStrip!.value as Vector4).w,
    });
    return { built, row, now };
  };

  it("are the picture and the wall's light as far as they are in, over the film", () => {
    const { built, row, now } = open();
    built.paint(0xa99bff, 1, undefined, 1);
    const film = now();
    expect(film.own).toBe(0);
    row.lmOwn.value = 1;
    built.live(RED);
    expect(now()).toEqual({ ...film, own: 1 });
    expect([...(built.soft.image.data as Uint8Array).slice(0, 3)]).toEqual([255, 0, 0]);
    row.lmGain.value = 0.25;
    built.live();
    expect(now().picture).toBeCloseTo(film.picture / 4);
    expect(now().thrown).toBe(0.25);
  });

  // A plain sheet of one colour read as an empty panel.
  it("keep the folds of a mode of one colour, a candle's too, whose LEDs flicker into one sheet", () => {
    const { built, row, now } = open();
    built.paint(0xff0000, 1);
    row.lmOwn.value = 1;
    built.live(RED);
    expect(now()).toMatchObject({ own: 1, folds: 1 });
    expect([...(built.soft.image.data as Uint8Array).slice(0, 3)]).toEqual([255, 0, 0]);
    built.live(lit((led) => 220 + 20 * (led % 2)));
    expect(now().folds).toBeGreaterThan(0.5);
  });

  // The strip went dark with each breath behind a TV and a wall that stayed fully lit.
  it("are the picture and the wall's light under an effect of one colour too", () => {
    const { built, row, now } = open();
    built.paint(0xff0000, 1);
    row.lmOwn.value = 1;
    built.live(lit(() => 0));
    expect(now().own).toBe(1);
    expect(Math.max(...Array.from(built.soft.image.data as Uint8Array).filter((_, i) => i % 4 < 3))).toBe(0);
    built.live(lit((led) => (led < 3 ? 255 : 0)));
    expect(now()).toMatchObject({ own: 1, folds: 0 });
  });

  // At a limit they would come and go at once, over a picture that hardly moves.
  it("lose the folds a little at a time as one side parts from the other", () => {
    const { built, row, now } = open();
    built.paint(0xff0000, 1);
    row.lmOwn.value = 1;
    const folds = [100, 104, 110, 120, 180].map((level) => {
      built.live(lit((led) => (led < 12 ? 100 : level)));
      return now().folds;
    });
    expect(folds[0]).toBe(1);
    expect(folds[1]).toBeGreaterThan(0.7);
    expect(folds).toEqual([...folds].sort((a, b) => b - a));
    expect(folds[4]).toBe(0);
  });

  // Halfway from Ambilight to a solid colour the drawn sunset was on the glass and the wall for a moment.
  it("let nothing of the film through as one mode eases into another", () => {
    const { built, row, now } = open();
    row.lmOwn.value = 1;
    built.live(lit(() => 200));
    const at = (film: number) => {
      built.paint(0xff2000, 1, undefined, film);
      const { own, film: shows, folds } = now();
      return { film: shows * (1 - own), folds };
    };
    for (const film of [1, 0.75, 0.51, 0.49, 0.25, 0]) expect(at(film).film).toBe(0);
    expect(at(0.51).folds - at(0.49).folds).toBeCloseTo(-0.02);
    expect([at(1).folds, at(0).folds]).toEqual([0, 1]);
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

describe("buildScreen — the tape behind it", () => {
  const LAYOUT: LedCalibrationConfig = { counts: { top: 34, right: 18, bottom: 26, left: 18 }, bottomMissing: 8, cornerOwnership: "horizontal", visualPreset: "subtle", startAnchor: "top-start", direction: "cw", totalLeds: 96 };
  const strip = { stripId: "s", startX: 1.45, startY: 0.05, endX: 2.05, endY: 0.05, ledCount: 96 };
  const build = (tv: Partial<TvAnchorPlacement> = {}, layout: LedCalibrationConfig | null = LAYOUT, over: Partial<RoomMapConfig> = {}, tape: ShapeTape = {}) => {
    const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: dims, tvAnchor: { x: 1.45, y: 0.05, width: 0.6, height: 0.05, screenKind: "monitor", ...tv }, furniture: [desk], usbStrips: [strip], ...over };
    return buildScreen(config, classifyFurniture(config), undefined, () => (layout ? { layout, ...tape } : undefined))!;
  };
  const chipsOf = (built: ReturnType<typeof build>) => {
    const found: Vector3[] = [];
    const [m, at] = [new Matrix4(), new Matrix4()];
    built.rim?.group.updateMatrixWorld(true);
    built.rim?.group.traverse((o) => {
      if (!(o instanceof InstancedMesh)) return;
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, m);
        found.push(new Vector3().setFromMatrixPosition(at.multiplyMatrices(o.matrixWorld, m)));
      }
    });
    return found;
  };

  it("draws every LED LED Setup has, on the panel's back, inside its edge and round the stand's gap", () => {
    for (const tv of [{}, { width: 0.8, screenAspect: "21:9" as const }]) {
      const built = build(tv);
      const { centre, width, height } = built.layout;
      const chips = chipsOf(built);
      expect(chips).toHaveLength(96);
      for (const { x, y, z } of chips) {
        expect(Math.abs(x - centre.x)).toBeLessThan(width / 2);
        expect(Math.abs(y - centre.y)).toBeLessThan(height / 2);
        // Behind the glass, whose curve brings its sides forward, and before the wall.
        expect(z).toBeLessThan(centre.z + (built.layout.width > 0.7 ? 0.06 : -0.008));
        expect(z).toBeGreaterThan(-dims.depthMeters / 2);
      }
      const low = chips.filter(({ y }) => y < centre.y - height / 2 + 0.03).map(({ x }) => Math.abs(x - centre.x));
      expect(Math.min(...low)).toBeGreaterThan((width * 3.5) / 34);
    }
  });

  it("folds what is left over on the panel's back, grey, for the strip as it hangs and as it is seen through the screen", () => {
    const built = build({}, LAYOUT, {}, { ledsPerMeter: 60, spare: 76 });
    expect(chipsOf(built)).toHaveLength(96 + 76);
    const greys = (group: Group) => {
      const found: InstancedMesh[] = [];
      group.traverse((o) => {
        if (o instanceof InstancedMesh && o.count === 76) found.push(o);
      });
      return found;
    };
    const { group, through } = built.rim!;
    expect([greys(group), greys(through)].map((found) => found.length)).toEqual([1, 1]);
    // From afar a stack of tape, its LEDs with those that are lit.
    expect(greys(group)[0]!.visible).toBe(false);
    built.rim!.setPixelsPerMetre(2000);
    expect(built.rim!.detailed() && greys(group)[0]!.visible).toBe(true);
    // The light it throws on the wall is the layout's.
    expect(built.layout.backlight).toEqual(build({}, LAYOUT, {}, { ledsPerMeter: 60 }).layout.backlight);
  });

  // It lit the wall under a TV whose strip leaves the bottom out.
  it("lights the wall from the edges that have LEDs, and from all of them before a layout says", () => {
    const edgesOf = (counts: Partial<LedCalibrationConfig["counts"]>) => build({}, { ...LAYOUT, counts: { ...LAYOUT.counts, ...counts } }).layout.backlight!;
    expect(edgesOf({})).toMatchObject({ from: 0, to: 1, edges: [1, 1, 1, 1] });
    expect(edgesOf({ bottom: 0 }).edges).toEqual([1, 1, 0, 1]);
    expect(edgesOf({ right: 0, left: 0 }).edges).toEqual([1, 0, 1, 0]);
    expect(build({}, null).layout.backlight!.edges).toEqual([1, 1, 1, 1]);
    // The strip's own run on the plan no longer says how far its light goes, once its layout does.
    expect(build({}, LAYOUT, { usbStrips: [{ ...strip, endX: 1.8 }] }).layout.backlight).toMatchObject({ from: 0, to: 1 });
  });

  // Twenty LEDs at sixty a metre are a third of a metre in the middle of a TV's top, and the whole edge glowed.
  it("lights the wall along the tape where its density leaves an edge part bare", () => {
    const counts = { top: 20, right: 18, bottom: 26, left: 18 };
    const edges = build({}, { ...LAYOUT, counts }, {}, { ledsPerMeter: 60 }).layout.backlight!.edges;
    expect(edges[0]).toBeCloseTo(20 / 60 / (0.6 - 0.032));
    // The stand's gap is part of its run, and an edge the tape fills is whole.
    expect(edges[1]).toBeCloseTo(18 / 60 / ((0.6 * 9) / 16 - 0.032));
    expect(edges[2]).toBeCloseTo(34 / 60 / (0.6 - 0.032));
    expect(build({}, { ...LAYOUT, counts: { ...counts, top: 60 } }, {}, { ledsPerMeter: 60 }).layout.backlight!.edges[0]).toBeCloseTo(1);
    // With none set, one LED is drawn as the whole edge, and lights it.
    expect(build({}, { ...LAYOUT, counts: { ...counts, top: 1 } }).layout.backlight!.edges[0]).toBeCloseTo(1);
  });

  it("draws none before LED Setup has a layout, or with no strip behind the screen", () => {
    expect(build({}, null).rim).toBeNull();
    expect(build({}, null).layout.backlight).not.toBeNull();
    expect(build({}, LAYOUT, { usbStrips: [] }).rim).toBeNull();
    expect(build({ backlightStripId: null }).rim).toBeNull();
  });
});

describe("buildScreen — how far off the wall", () => {
  // The showroom's TV: 16 cm out in an 8 m room, which puts its bracket right on the width it changes at.
  it("measures it as the scene does, so a screen on a limit keeps the bracket it had", () => {
    const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 12.5, depthMeters: 8, heightMeters: 2.7 }, tvAnchor: { x: 3.6, y: 0.12, width: 1.4, height: 0.08 }, furniture: [], usbStrips: [] };
    const { parts, layout } = buildScreen(config, classifyFurniture(config))!;
    const arm = parts
      .map((part) => new Box3().setFromBufferAttribute(part.geometry.getAttribute("position") as BufferAttribute))
      .find((box) => Math.abs(box.max.y - box.min.y - 0.09) < 1e-4 && box.min.y < layout.centre.y && box.max.y > layout.centre.y)!;
    expect(arm.max.x - arm.min.x).toBeCloseTo(0.07);
  });
});

describe("buildScreen — its style", () => {
  const unit = { id: "unit", type: "storage" as const, variant: "tvUnit" as const, x: 0.9, y: 0, width: 2, height: 0.45, rotation: 180 };
  const strip = { stripId: "s", startX: 1.4, startY: 0.05, endX: 2.6, endY: 0.05, ledCount: 60 };
  const build = (tvAnchor: Partial<TvAnchorPlacement>, furniture: RoomMapConfig["furniture"] = [unit], models?: typeof accents) => {
    const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: dims, tvAnchor: { x: 1.3, y: 0.06, width: 1.4, height: 0.08, ...tvAnchor }, furniture, usbStrips: [strip] };
    return buildScreen(config, classifyFurniture(config), models)!;
  };
  const boxes = (built: ReturnType<typeof build>) => built.parts.map((part) => new Box3().setFromBufferAttribute(part.geometry.getAttribute("position") as BufferAttribute));
  const verts = (built: ReturnType<typeof build>) => built.parts.map((part) => part.geometry.getAttribute("position").count);
  const onDesk = { x: 1.45, width: 0.7, height: 0.05, screenKind: "monitor" as const };

  it("draws a screen that names none the same with the styles' models at hand", () => {
    for (const [tv, on] of [[{}, [unit]], [{ mountHeightMeters: 0.9 }, [unit]], [onDesk, [desk]], [{ ...onDesk, screenAspect: "21:9" as const }, [desk]]] as const) {
      expect(verts(build(tv, [...on], accents))).toEqual(verts(build(tv, [...on])));
    }
  });

  it("draws the kind's own while the styles' models are missing", () => {
    expect(verts(build({ screenStyle: "frame" }))).toEqual(verts(build({})));
  });

  it("keeps the glass its size and place, whatever holds it", () => {
    const glass = (tv: Partial<TvAnchorPlacement>, on: RoomMapConfig["furniture"]) => {
      const { panel, layout } = build(tv, on, accents);
      return [new Box3().setFromBufferAttribute(panel.geometry.getAttribute("position") as BufferAttribute), layout.centre];
    };
    for (const screenStyle of ["plate", "frame"] as const) expect(glass({ screenStyle }, [unit])).toEqual(glass({}, [unit]));
    for (const screenStyle of ["disc", "arm"] as const) expect(glass({ ...onDesk, screenStyle }, [desk])).toEqual(glass(onDesk, [desk]));
  });

  it("frames a TV round its panel, clear of the wall and of the unit under it", () => {
    for (const [y, mountHeightMeters] of [[0, 1.2], [0.06, 0.87], [0.06, 1.5]] as const) {
      const built = build({ y, mountHeightMeters, screenStyle: "frame" }, [unit], accents);
      const frame = built.parts.filter((part) => part.finish === "wood");
      expect(frame).toHaveLength(4);
      const round = new Box3();
      for (const part of frame) round.union(new Box3().setFromBufferAttribute(part.geometry.getAttribute("position") as BufferAttribute));
      expect(round.max.x - round.min.x).toBeCloseTo(1.4 + 2 * 0.034);
      expect(round.min.y).toBeGreaterThan(0.46);
      expect(round.min.z + dims.depthMeters / 2).toBeGreaterThan(0.0119);
    }
  });

  it("measures the light on the wall from a frame's outer edge", () => {
    const uv = (screenStyle?: "frame") => build({ screenStyle }, [unit], accents).spill({ width: 4, top: 2.2 }).geometry.getAttribute("uv");
    const [framed, bare] = [uv("frame"), uv()];
    const past = (at: typeof framed, i: number) => Math.max(Math.abs(at.getX(i) - 0.5), Math.abs(at.getY(i) - 0.5));
    for (let i = 0; i < bare.count; i++) {
      if (past(bare, i) > 0.6) expect(past(framed, i)).toBeLessThan(past(bare, i));
      else expect(past(framed, i)).toBeLessThanOrEqual(past(bare, i) + 1e-6);
    }
  });

  // Drawn as if centimetres nearer than it is, the wall's light washed over a picture beside the screen.
  it("lets the light on the wall fall behind what hangs there, and is as it was where nothing does", () => {
    const built = build({}, [unit], accents);
    expect(built.spill({ width: 4, top: 2.2 }).material).toMatchObject({ polygonOffset: true });
    const { material, geometry } = built.spill({ width: 4, top: 2.2, hung: true });
    expect(material).toMatchObject([{ polygonOffset: true }, { polygonOffset: false }]);
    expect(geometry.groups.map((group) => group.materialIndex)).toEqual([0, 1]);
    expect(geometry.groups[1]!.start + geometry.groups[1]!.count).toBe(geometry.index!.count);
  });

  it("stands a plate, a disc and an arm on the top under them, and none through it but the arm's jaw", () => {
    const styles = [[{ screenStyle: "plate", mountHeightMeters: 0.95 }, unit, 0.46], [{ ...onDesk, screenStyle: "disc" }, desk, DESK_TOP], [{ ...onDesk, screenStyle: "arm" }, desk, DESK_TOP]] as const;
    for (const [tv, on, top] of styles) {
      expect(verts(build(tv, [on], accents)), tv.screenStyle).not.toEqual(verts(build({ ...tv, screenStyle: undefined }, [on], accents)));
      const built = boxes(build(tv, [on], accents));
      const lowest = Math.min(...built.map((box) => box.min.y));
      if (tv.screenStyle === "arm") expect(lowest).toBeGreaterThan(top - 0.09);
      else expect(lowest).toBeCloseTo(top, 3);
      // On the top, not over its edges.
      const foot = built.filter((box) => box.min.y < top + 0.004 && box.min.y > top - 0.004);
      for (const box of foot) {
        expect(box.min.z + dims.depthMeters / 2).toBeGreaterThanOrEqual(on.y - 1e-6);
        expect(box.max.z + dims.depthMeters / 2).toBeLessThanOrEqual(on.y + on.height);
      }
    }
  });

  it("puts no part of an arm behind the wall its desk stands against", () => {
    const built = boxes(build({ ...onDesk, screenStyle: "arm" }, [desk], accents));
    for (const box of built) expect(box.min.z + dims.depthMeters / 2).toBeGreaterThanOrEqual(-1e-6);
  });
});
