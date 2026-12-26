import { Box3, BoxGeometry, type BufferGeometry, DirectionalLight, Group, HemisphereLight, InstancedMesh, type Material, Matrix4, Mesh, MeshBasicMaterial, type Object3D, RingGeometry, type Scene, type Texture, Vector3 } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";

import { furnitureObjectId, hueChannelObjectId, TV_ANCHOR_OBJECT_ID } from "@/features/room-map/model/objectId";
import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import { DEFAULT_ROOM_MAP, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { LedStrip } from "@/shared/contracts/strips";

import { pickObject } from "../../model/picking";
import { pictureDrawn } from "../../model/pictureDrawn";
import * as accents from "../scene/accents";
import { hueChannelScenePoint, roomToScene, tvMountHeight } from "../../model/roomSpace";
import { BLOOM_LAYER, OVERLAY } from "../scene/bloom";
import { LAMP_LIGHTS } from "../scene/lampLights";
import { buildRoomScene, disposeScene } from "../roomScene";

const OPTIONS = { shadows: true, lambert: false };

const furnished: RoomMapConfig = {
  ...DEFAULT_ROOM_MAP,
  furniture: [
    { id: "sofa", type: "sofa", x: 1, y: 2.5, width: 2, height: 0.9 },
    { id: "chair", type: "chair", x: 3.5, y: 1, width: 0.5, height: 0.5, rotation: 90 },
  ],
  tvAnchor: { x: 1.5, y: 0, width: 1.4, height: 0.1 },
  hueChannels: [
    { channelIndex: 0, x: -0.8, y: 0.8, z: 0.2, zOrigin: "bridge" },
    { channelIndex: 1, x: 0.8, y: 0.8, z: 0 },
  ],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("buildRoomScene", () => {
  it("builds without a warning from three", () => {
    const warn = vi.spyOn(console, "warn");
    disposeScene(buildRoomScene(furnished, OPTIONS).scene);
    expect(warn).not.toHaveBeenCalled();
  });

  it("builds an empty room with no decals or lamps", () => {
    const { scene } = buildRoomScene(DEFAULT_ROOM_MAP, OPTIONS);
    let instanced = 0;
    scene.traverse((object) => {
      if (object instanceof InstancedMesh) instanced += 1;
    });
    expect(instanced).toBe(0);
    disposeScene(scene);
  });

  it("reports a wall cut only when the walls change", () => {
    const room = buildRoomScene(furnished, OPTIONS);
    const towardBack = new Vector3(0, 0, 1);
    expect(room.cutWalls(towardBack)).toBe(true);
    expect(room.cutWalls(towardBack)).toBe(false);
    expect(room.cutWalls(new Vector3(1, 0, 0))).toBe(true);
    disposeScene(room.scene);
  });
});

describe("buildRoomScene — a corner desk", () => {
  const config: RoomMapConfig = {
    ...DEFAULT_ROOM_MAP,
    furniture: [
      { id: "desk", type: "table", variant: "desk", x: 1, y: 0, width: 1.6, height: 1.4, deskShape: "cornerLeft" },
      { id: "chair", type: "chair", variant: "office", x: 1.75, y: 0.78, width: 0.58, height: 0.58 },
    ],
  };
  const pressed = (rotation: number, x: number, y: number) => {
    const [desk, chair] = config.furniture;
    const room = buildRoomScene({ ...config, furniture: [{ ...desk!, rotation }, chair!] }, { ...OPTIONS, accents });
    const at = roomToScene(x, y, 5, config.dimensions);
    const hit = pickObject({ origin: at, direction: { x: 0, y: -1, z: 0 } }, room.pickables);
    disposeScene(room.scene);
    return hit;
  };

  it("is picked on its run and its wing, and leaves its open corner to the chair and the floor", () => {
    expect(pressed(0, 2.3, 0.3)).toBe("furniture-desk");
    expect(pressed(0, 1.2, 1.2)).toBe("furniture-desk");
    expect(pressed(0, 2.0, 1.0)).toBe("furniture-chair");
    expect(pressed(0, 2.5, 1.35)).toBeNull();
  });

  it("turns its open corner with it", () => {
    // Half a turn about its middle: the run is now at the front, the wing at the right.
    expect(pressed(180, 1.2, 1.2)).toBe("furniture-desk");
    expect(pressed(180, 2.4, 0.2)).toBe("furniture-desk");
    expect(pressed(180, 1.3, 0.2)).toBeNull();
  });
});

describe("buildRoomScene — structures", () => {
  const built: RoomMapConfig = {
    ...DEFAULT_ROOM_MAP,
    structures: [
      { id: "w", kind: "window", x: 2.5, y: 0, width: 1.2, sillMeters: 0.9, heightMeters: 1.2 },
      { id: "b", kind: "beam", x1: 1, y1: 0, x2: 1, y2: 4, width: 0.2, dropMeters: 0.3 },
      { id: "c", kind: "column", x: 4, y: 3, width: 0.4, depth: 0.4 },
    ],
  };
  const meshes = (scene: Scene) => {
    const out: Mesh[] = [];
    scene.traverse((object) => {
      if (object instanceof Mesh && !(object instanceof InstancedMesh)) out.push(object);
    });
    return out;
  };
  // Points of what is drawn on the TV wall's face above the sill: the window, in the finish meshes.
  const windowPoints = (scene: Scene) =>
    meshes(scene)
      .filter((mesh) => mesh.scale.y === 1)
      .reduce((n, mesh) => {
        const position = mesh.geometry.getAttribute("position");
        for (let i = 0; i < position.count; i++) if (position.getY(i) > 1 && Math.abs(position.getX(i)) < 0.7 && Math.abs(position.getZ(i) + 1.98) < 0.04) n += 1;
        return n;
      }, 0);

  it("hides a cut wall's window and a column in the camera's line, keeps a beam while one wall under it stands, and brings them back", () => {
    const room = buildRoomScene(built, OPTIONS);
    const beam = meshes(room.scene).find((mesh) => {
      const box = new Box3().setFromObject(mesh);
      return box.getSize(new Vector3()).z > 3.9 && box.min.y > 1;
    })!;
    const column = meshes(room.scene).find((mesh) => Math.abs(mesh.position.x - 1.5) < 1e-6 && Math.abs(mesh.position.z - 1) < 1e-6)!;
    const standing = column.scale.y;
    expect(windowPoints(room.scene)).toBeGreaterThan(0);
    expect(beam.visible).toBe(true);

    room.cutWalls(new Vector3(0.3, 0, -1).normalize());
    expect(windowPoints(room.scene)).toBe(0);
    expect(beam.visible).toBe(true);
    expect(column.scale.y).toBe(standing);

    room.cutWalls(new Vector3(1, 0, 1).normalize());
    expect(windowPoints(room.scene)).toBeGreaterThan(0);
    expect(column.scale.y).toBeLessThan(standing);

    // Off the camera's line, a near column stands: cut for being near, it read as a stool.
    room.cutWalls(new Vector3(1, 0, -1).normalize());
    expect(column.scale.y).toBe(standing);
    disposeScene(room.scene);
  });

  it("keeps a column with a strip round it, and stands it as high as the tape goes", () => {
    const strip: UsbStripPlacement = { stripId: "s", startX: 4, startY: 3, endX: 4, endY: 3, ledCount: 180, ledsPerMeter: 60, wrap: { diameterMeters: 0.1, turns: 1.2 } };
    const room = buildRoomScene({ ...built, tvAnchor: undefined, usbStrips: [strip] }, OPTIONS);
    const column = meshes(room.scene).find((mesh) => mesh.scale.y !== 1 && Math.abs(mesh.position.x - 1.5) < 1e-6 && Math.abs(mesh.position.z - 1) < 1e-6)!;
    const pick = room.pickables.find((p) => p.id === "usb-s")!;
    const top = pick.centre.y + pick.half[1];
    expect(top).toBeGreaterThan(room.standing);
    expect(column.scale.y).toBeGreaterThan(top);
    room.cutWalls(new Vector3(1, 0, 1).normalize());
    expect(column.scale.y).toBeGreaterThan(top);
    disposeScene(room.scene);
  });

  // Carried over a column that was cut away, the tape hung in the air round its stub.
  it("stands a cut column up while a strip is held round it", () => {
    const strip: UsbStripPlacement = { stripId: "s", startX: 2, startY: 3, endX: 2, endY: 3, ledCount: 180, ledsPerMeter: 60, wrap: { diameterMeters: 0.1, turns: 8 } };
    const room = buildRoomScene({ ...built, tvAnchor: undefined, usbStrips: [strip] }, OPTIONS);
    const column = meshes(room.scene).find((mesh) => mesh.scale.y !== 1 && Math.abs(mesh.position.x - 1.5) < 1e-6 && Math.abs(mesh.position.z - 1) < 1e-6)!;
    const from = new Vector3(1, 0, 1).normalize();
    room.cutWalls(from);
    expect(column.scale.y).toBeLessThan(0.5);
    room.holdStrip("usb-s", { ...strip, startX: 4, endX: 4 });
    room.cutWalls(from);
    expect(column.scale.y).toBeGreaterThanOrEqual(room.standing);
    room.holdStrip("usb-s", null);
    room.cutWalls(from);
    expect(column.scale.y).toBeLessThan(0.5);
    disposeScene(room.scene);
  });

  it("offers a window to a click while its wall stands, and marks it on the wall", () => {
    const room = buildRoomScene({ ...DEFAULT_ROOM_MAP, structures: [{ id: "w", kind: "window", x: 0, y: 2, width: 1.2, sillMeters: 0.9, heightMeters: 1.2 }] }, OPTIONS);
    const from = (x: number) => ({ origin: { x, y: 1.5, z: 0 }, direction: { x: -1, y: 0, z: 0 } });
    room.cutWalls(new Vector3(1, 0, 0));
    expect(pickObject(from(2), room.pickables)).toBe("window-w");
    expect(room.select("window-w")).toBe(true);
    const mark = meshes(room.scene).find((mesh) => mesh.geometry.name === "floorBand")!;
    const box = new Box3().setFromObject(mark);
    expect(box.max.x - box.min.x).toBeLessThan(0.01);
    expect(box.min.x).toBeGreaterThan(-2.5);
    expect(box.max.z - box.min.z).toBeGreaterThan(1.2);
    room.cutWalls(new Vector3(-1, 0, 0));
    expect(pickObject(from(2), room.pickables)).toBeNull();
    disposeScene(room.scene);
  });

  // The frame of a picked window stayed in the air where its wall had been.
  it("takes the mark of what hangs on a cut wall away with it, picked before or after, and brings it back", () => {
    const structures: RoomMapConfig["structures"] = [
      { id: "w", kind: "window", x: 0, y: 2, width: 1.2, sillMeters: 0.9, heightMeters: 1.2 },
      { id: "p", kind: "picture", x: 0, y: 0.7, width: 0.6, bottomMeters: 1.2, heightMeters: 0.6 },
    ];
    const room = buildRoomScene({ ...DEFAULT_ROOM_MAP, structures }, { ...OPTIONS, accents });
    const marks = () => {
      const shown: Mesh[] = [];
      room.scene.traverseVisible((o) => {
        if (o instanceof Mesh && o.geometry.name === "floorBand") shown.push(o);
      });
      return shown.length;
    };
    const [standing, cut] = [new Vector3(1, 0, 0), new Vector3(-1, 0, 0)];
    room.cutWalls(standing);
    room.select("window-w");
    room.selectGroup(["picture-p"]);
    expect(marks()).toBe(2);
    room.cutWalls(cut);
    expect(marks()).toBe(0);
    room.select("picture-p");
    room.selectGroup([]);
    expect(marks()).toBe(0);
    room.cutWalls(standing);
    expect(marks()).toBe(1);
    room.select("furniture-gone");
    room.cutWalls(cut);
    room.cutWalls(standing);
    expect(marks()).toBe(0);
    disposeScene(room.scene);
  });

  it("lifts a picture off its wall alone, and hides it with a cut wall", () => {
    const room = buildRoomScene(
      { ...DEFAULT_ROOM_MAP, structures: [{ id: "p", kind: "picture", x: 2.5, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 }, { id: "w", kind: "window", x: 1, y: 0, width: 1, sillMeters: 0.9, heightMeters: 1 }] },
      { ...OPTIONS, accents },
    );
    const from = { origin: { x: 0, y: 1.5, z: 1 }, direction: { x: 0, y: 0, z: -1 } };
    room.cutWalls(new Vector3(0, 0, 1));
    expect(pickObject(from, room.pickables)).toBe("picture-p");
    const lifted = room.lift("picture-p")!;
    lifted.moveTo(0, 1);
    const group = room.scene.children[room.scene.children.length - 1]!;
    const size = new Box3().setFromObject(group).getSize(new Vector3());
    expect(size.x).toBeCloseTo(0.8);
    lifted.restore();
    room.cutWalls(new Vector3(0, 0, -1));
    expect(pickObject(from, room.pickables)).toBeNull();
    disposeScene(room.scene);
  });

  it.each([
    ["as it is stored", 1.2, 2.5, undefined],
    ["under walls at their highest", 2.2, 2.4, undefined],
    ["under the higher walls a high screen has", 2.2, 2.4, 1.9],
    ["smaller in a very low room", 1.2, 0.7, undefined],
  ])("draws a picture where the map takes it to hang: %s", (_name, bottomMeters, heightMeters, mount) => {
    const picture = { id: "p", kind: "picture" as const, x: 4, y: 0, width: 0.8, bottomMeters, heightMeters: 0.6 };
    const config: RoomMapConfig = {
      ...DEFAULT_ROOM_MAP,
      dimensions: { widthMeters: 5, depthMeters: 4, heightMeters },
      ...(mount !== undefined && { tvAnchor: { x: 1, y: 0, width: 1, height: 0.1, mountHeightMeters: mount } }),
      structures: [picture],
    };
    const room = buildRoomScene(config, { ...OPTIONS, accents });
    const drawn = room.pickables.find((pick) => pick.id === "picture-p")!;
    const hangs = pictureDrawn(config, picture);
    expect(drawn.half[1] * 2).toBeCloseTo(hangs.heightMeters, 6);
    expect(drawn.centre.y - drawn.half[1]).toBeCloseTo(hangs.bottomMeters, 6);
    disposeScene(room.scene);
  });

  it("lifts a window with its curtains and nothing else of its wall, and puts it back", () => {
    const window_ = { id: "w", kind: "window" as const, x: 1, y: 0, width: 1, sillMeters: 0.9, heightMeters: 1, curtains: "open" as const };
    const room = buildRoomScene({ ...DEFAULT_ROOM_MAP, structures: [window_, { ...window_, id: "o", x: 3.8 }] }, { ...OPTIONS, accents });
    const drawnBy = (from: number, to: number) =>
      meshes(room.scene)
        .filter((mesh) => mesh.scale.y === 1 && mesh.parent === room.scene)
        .reduce((n, { geometry }) => {
          const position = geometry.getAttribute("position");
          for (let i = 0; i < position.count; i++) if (position.getY(i) > 1 && position.getX(i) > from && position.getX(i) < to && position.getZ(i) < -1.8) n += 1;
          return n;
        }, 0);
    const [one, other] = [drawnBy(-2.5, -0.4), drawnBy(0, 2.5)];
    expect(one).toBeGreaterThan(0);
    const lifted = room.lift("window-w")!;
    lifted.moveTo(0, 1);
    const size = new Box3().setFromObject(room.scene.children[room.scene.children.length - 1]!).getSize(new Vector3());
    // The rod and its cloth, down to the floor.
    expect(size.x).toBeGreaterThan(1.6);
    expect(size.y).toBeGreaterThan(1.8);
    expect([drawnBy(-2.5, -0.4), drawnBy(0, 2.5)]).toEqual([0, other]);
    lifted.restore();
    expect([drawnBy(-2.5, -0.4), drawnBy(0, 2.5)]).toEqual([one, other]);
    disposeScene(room.scene);
  });

  it("closes a lifted door's gap in its wall and no other's, takes its leaf along shut, and opens the gap again", () => {
    const door = { id: "d", kind: "door" as const, x: 1, y: 0, width: 0.9, heightMeters: 2, hinge: "left" as const, swing: "in" as const };
    const room = buildRoomScene({ ...DEFAULT_ROOM_MAP, structures: [door, { ...door, id: "o", x: 3.5 }] }, OPTIONS);
    room.cutWalls(new Vector3(0, 0, 1));
    const tvWall = meshes(room.scene).find((mesh) => mesh.position.z < -2 && mesh.scale.y > 1)!;
    const openAt = (x: number) => {
      const position = tvWall.geometry.getAttribute("position");
      const edges = Array.from({ length: position.count }, (_, i) => position.getX(i) + tvWall.position.x);
      return edges.some((at) => Math.abs(at - (x - 2.5 - 0.45)) < 1e-6);
    };
    const drawn = meshes(room.scene).length;
    expect([openAt(1), openAt(3.5)]).toEqual([true, true]);
    const from = { origin: { x: -1.5, y: 1, z: 1 }, direction: { x: 0, y: 0, z: -1 } };
    expect(pickObject(from, room.pickables)).toBe("door-d");
    const lifted = room.lift("door-d")!;
    expect([openAt(1), openAt(3.5)]).toEqual([false, true]);
    lifted.moveTo(0, 0);
    const held = room.scene.children[room.scene.children.length - 1]!;
    const box = new Box3().setFromObject(held);
    expect((box.min.x + box.max.x) / 2).toBeCloseTo(0);
    expect(box.max.z - box.min.z).toBeLessThan(0.07);
    expect(box.max.y).toBeCloseTo(2.05 - (2 - Math.min(2, room.standing - 0.05)), 1);
    lifted.restore();
    expect([openAt(1), openAt(3.5)]).toEqual([true, true]);
    expect(meshes(room.scene)).toHaveLength(drawn);
    disposeScene(room.scene);
  });

  describe("drawn anew on its wall", () => {
    const pane = { id: "w", kind: "window" as const, x: 2.5, y: 0, width: 1, sillMeters: 0.9, heightMeters: 0.8 };
    const door = { id: "d", kind: "door" as const, x: 0.7, y: 0, width: 0.8, heightMeters: 1.6, hinge: "left" as const, swing: "in" as const };
    const picture = { id: "p", kind: "picture" as const, x: 4, y: 0, width: 0.6, bottomMeters: 0.8, heightMeters: 0.4 };
    const config = (...over: object[]): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, structures: [pane, door, picture].map((item, i) => ({ ...item, ...over[i] })) });
    const boxOf = (room: ReturnType<typeof buildRoomScene>, id: string) => {
      const { centre, half } = room.pickables.find((p) => p.id === id)!;
      return { centre, half: half.map((v) => Math.round(v * 1000) / 1000) };
    };
    /** Every point drawn on the TV wall's face, as the room is seen. */
    const points = (room: ReturnType<typeof buildRoomScene>) => {
      const seen = new Set<string>();
      room.scene.updateMatrixWorld(true);
      room.scene.traverseVisible((o) => {
        if (!(o instanceof Mesh) || !(o.geometry as BufferGeometry).getAttribute("normal") || o.scale.y !== 1) return;
        const at = (o.geometry as BufferGeometry).getAttribute("position");
        for (let i = 0; i < at.count; i++) if (at.getY(i) > 0.3 && at.getZ(i) < -1.9) seen.add([at.getX(i), at.getY(i), at.getZ(i)].map((v) => v.toFixed(3)).join());
      });
      return seen;
    };

    it.each([
      ["a wider window", [{ width: 1.4 }]],
      ["a door in a wider gap", [{}, { width: 1 }]],
      ["a picture put higher", [{}, {}, { bottomMeters: 1 }]],
      ["all three", [{ sillMeters: 0.7 }, { heightMeters: 1.5 }, { width: 0.9 }]],
    ])("looks as the room built with it: %s", (_, over) => {
      const next = config(...over);
      const room = buildRoomScene(config(), { ...OPTIONS, accents });
      const built = buildRoomScene(next, { ...OPTIONS, accents });
      const changed = new Set(["window-w", "door-d", "picture-p"].filter((__, i) => Object.keys(over[i] ?? {}).length > 0));
      for (const each of [room, built]) each.cutWalls(new Vector3(0, 0, 1));
      const drawables = meshes(room.scene).length;
      expect(room.rehang(next, changed)).toBe(true);
      for (const id of ["window-w", "door-d", "picture-p"]) expect(boxOf(room, id)).toEqual(boxOf(built, id));
      expect(points(room)).toEqual(points(built));
      // A run of steps leaves no more behind than the one.
      const once = meshes(room.scene).length;
      room.rehang(next, changed);
      expect(meshes(room.scene)).toHaveLength(once);
      expect(once).toBeGreaterThan(drawables);
      room.rehang(config(), changed);
      const first = buildRoomScene(config(), { ...OPTIONS, accents });
      first.cutWalls(new Vector3(0, 0, 1));
      expect(points(room)).toEqual(points(first));
      for (const each of [room, built, first]) disposeScene(each.scene);
    });

    it("raises the walls with a window that goes over their top, and stays away with a wall cut down", () => {
      const room = buildRoomScene(config(), { ...OPTIONS, accents });
      const low = room.standing;
      const from = { origin: { x: 0, y: 1.2, z: 1 }, direction: { x: 0, y: 0, z: -1 } };
      expect(room.rehang(config({ heightMeters: 1.2 }), new Set(["window-w"]))).toBe(true);
      expect(room.standing).toBeGreaterThan(low);
      expect(pickObject(from, room.pickables)).toBe("window-w");
      room.cutWalls(new Vector3(0, 0, -1));
      expect(pickObject(from, room.pickables)).toBeNull();
      const cut = points(room);
      room.rehang(config({ heightMeters: 1 }), new Set(["window-w"]));
      expect(points(room)).toEqual(cut);
      expect(pickObject(from, room.pickables)).toBeNull();
      room.cutWalls(new Vector3(0, 0, 1));
      expect(pickObject(from, room.pickables)).toBe("window-w");
      disposeScene(room.scene);
    });

    it("leaves one that goes to another wall, or is too small to draw, to a build", () => {
      const room = buildRoomScene(config(), { ...OPTIONS, accents });
      const before = points(room);
      expect(room.rehang(config({ x: 0, y: 2 }), new Set(["window-w"]))).toBe(false);
      expect(room.rehang(config({ heightMeters: 0.05 }), new Set(["window-w"]))).toBe(false);
      expect(points(room)).toEqual(before);
      disposeScene(room.scene);
    });
  });

  it("keeps a door's gap and sill in a cut wall, and nothing there to press", () => {
    const door = { id: "d", kind: "door" as const, x: 2.5, y: 0, width: 0.9, heightMeters: 2, hinge: "left" as const, swing: "in" as const };
    const room = buildRoomScene({ ...DEFAULT_ROOM_MAP, structures: [door] }, OPTIONS);
    const from = { origin: { x: 0, y: 1, z: 1 }, direction: { x: 0, y: 0, z: -1 } };
    room.cutWalls(new Vector3(0, 0, -1));
    expect(pickObject(from, room.pickables)).toBeNull();
    room.cutWalls(new Vector3(0, 0, 1));
    expect(pickObject(from, room.pickables)).toBe("door-d");
    disposeScene(room.scene);
  });

  it("eases a wall down and up as the camera turns, its window gone for the whole way", () => {
    const room = buildRoomScene(built, OPTIONS);
    const tvWall = meshes(room.scene).find((mesh) => mesh.position.z < -2 && mesh.scale.y > 1)!;
    const standing = tvWall.scale.y;
    const settle = (direction: Vector3) => {
      for (let i = 0; i < 60 && room.settling(); i++) room.cutWalls(direction, 16);
    };
    const front = new Vector3(0.3, 0, -1).normalize();
    room.cutWalls(front, 16);
    expect(tvWall.scale.y).toBeLessThan(standing);
    expect(tvWall.scale.y).toBeGreaterThan(1);
    expect(room.settling()).toBe(true);
    expect(windowPoints(room.scene)).toBe(0);
    settle(front);
    expect(room.settling()).toBe(false);
    expect(tvWall.scale.y).toBeCloseTo(0.2);

    const back = new Vector3(1, 0, 1).normalize();
    room.cutWalls(back, 16);
    expect(tvWall.scale.y).toBeGreaterThan(0.2);
    expect(windowPoints(room.scene)).toBe(0);
    settle(back);
    expect(tvWall.scale.y).toBe(standing);
    expect(windowPoints(room.scene)).toBeGreaterThan(0);
    disposeScene(room.scene);
  });

  it("hides a beam once every wall it rests on is cut", () => {
    const corner: RoomMapConfig = { ...DEFAULT_ROOM_MAP, structures: [{ id: "b", kind: "beam", x1: 0, y1: 1, x2: 2, y2: 0, width: 0.2, dropMeters: 0.3 }] };
    const room = buildRoomScene(corner, OPTIONS);
    const beam = meshes(room.scene).find((mesh) => new Box3().setFromObject(mesh).min.y > 1 && mesh.scale.y === 1 && mesh.geometry.getAttribute("position").count === 24)!;
    room.cutWalls(new Vector3(-1, 0, 0));
    expect(beam.visible).toBe(true);
    room.cutWalls(new Vector3(-1, 0, -1).normalize());
    expect(beam.visible).toBe(false);
    disposeScene(room.scene);
  });

  // The walls stood at 70% of a 2.5 m room, 1.75 m: a window 0.9 + 1.2 m tall ran through their top.
  it("stands the walls above the tallest window, up to 85% of the ceiling", () => {
    const room = buildRoomScene(built, OPTIONS);
    const column = meshes(room.scene).find((mesh) => Math.abs(mesh.position.x - 1.5) < 1e-6)!;
    expect(column.scale.y).toBeCloseTo(2.125);
    disposeScene(room.scene);
  });
});

describe("buildRoomScene — draw budget", () => {
  const drawables = (config: RoomMapConfig) => {
    const { scene } = buildRoomScene(config, OPTIONS);
    let count = 0;
    scene.traverse((object) => {
      if ((object as { isMesh?: boolean }).isMesh || (object as { isPoints?: boolean }).isPoints) count += 1;
    });
    disposeScene(scene);
    return count;
  };

  it("adds no draw for a light drawn as its fixture", () => {
    const lamps = [0, 1].map((i) => ({ channelIndex: i, x: -0.2 + i * 0.4, y: 0, z: 0.3, zOrigin: "bridge" as const }));
    const bulbs = drawables({ ...furnished, hueChannels: lamps });
    const scene = buildRoomScene({ ...furnished, hueChannels: lamps }, { ...OPTIONS, lampFamilies: new Map([[0, "floorLamp"], [1, "playBar"]]) });
    let fixtures = 0;
    scene.scene.traverse((object) => {
      if ((object as { isMesh?: boolean }).isMesh || (object as { isPoints?: boolean }).isPoints) fixtures += 1;
    });
    disposeScene(scene.scene);
    expect(fixtures).toBe(bulbs);
  });

  it("adds one draw for a second monitor's glass and none for each more", () => {
    const monitor = (id: string, x: number) => ({ id, type: "other" as const, variant: "monitor" as const, x, y: 1.6, width: 0.6, height: 0.2, rotation: 180 });
    const table = { id: "t", type: "table" as const, x: 0.5, y: 1.5, width: 2.4, height: 0.7 };
    // Everything a monitor is made of but its glass, in the room already.
    const before = { ...furnished, furniture: [...furnished.furniture, table, { ...monitor("s", 0.6), variant: "speaker" as const, width: 0.17 }] };
    const drawn = (config: RoomMapConfig) => {
      const { scene } = buildRoomScene(config, { ...OPTIONS, accents });
      let count = 0;
      scene.traverse((object) => {
        if (object instanceof Mesh) count += 1;
      });
      disposeScene(scene);
      return count;
    };
    const one = drawn({ ...before, furniture: [...before.furniture, monitor("a", 0.9)] });
    expect(one).toBe(drawn(before) + 1);
    expect(drawn({ ...before, furniture: [...before.furniture, monitor("a", 0.9), monitor("b", 1.6), monitor("c", 3)] })).toBe(one);
  });

  it("adds no draw for each window more, picked and lifted by itself", () => {
    const window_ = { id: "w", kind: "window" as const, x: 1.5, y: 0, width: 1, sillMeters: 0.9, heightMeters: 1.2 };
    const one = drawables({ ...furnished, structures: [window_] });
    const four = [window_, { ...window_, id: "b", x: 3.5 }, { ...window_, id: "c", x: 0, y: 2 }, { ...window_, id: "d", x: 5, y: 2 }];
    expect(drawables({ ...furnished, structures: four })).toBe(one);
  });

  it("adds no draw for each door more either", () => {
    const door = { id: "d", kind: "door" as const, x: 1.5, y: 0, width: 0.9, heightMeters: 2, hinge: "left" as const, swing: "in" as const };
    const one = drawables({ ...furnished, structures: [door] });
    expect(drawables({ ...furnished, structures: [door, { ...door, id: "b", x: 3.5 }, { ...door, id: "c", x: 0, y: 2 }] })).toBe(one);
  });

  it("lights an unlit room from night to day by its ambient light, a room with no lamps at its evening by default", () => {
    const off = { level: 0, ambient: 0, strip: 0 };
    const hemi = (config: RoomMapConfig, daylight: number) => {
      const room = buildRoomScene(config, OPTIONS);
      room.setMood(null, { ...off, daylight });
      let intensity = 0;
      room.scene.traverse((object) => {
        if (object instanceof HemisphereLight) intensity = object.intensity;
      });
      disposeScene(room.scene);
      return intensity;
    };
    const bare = { ...furnished, hueChannels: [] };
    expect(hemi(bare, 0.35)).toBeCloseTo(0.8, 5);
    expect(hemi(bare, 0)).toBeLessThan(0.8);
    expect(hemi(bare, 1)).toBeGreaterThan(0.8);
    expect(hemi(furnished, 0)).toBeLessThan(hemi(furnished, 0.35));
    expect(hemi(furnished, 0.35)).toBeLessThan(hemi(bare, 0.35));
    expect(hemi(furnished, 1)).toBeGreaterThan(hemi(furnished, 0.35));
  });

  // A window stayed a dusk pane at full day.
  it("shows a brighter sky through its windows by day than by night, whatever the lamps do", () => {
    const window_ = { id: "w", kind: "window" as const, x: 0, y: 2, width: 1.2, sillMeters: 0.9, heightMeters: 1.2 };
    const room = buildRoomScene({ ...furnished, structures: [window_] }, OPTIONS);
    const sky = (daylight: number, level: number) => {
      room.setMood(0xff0000, { level, ambient: level, strip: level, daylight });
      const panes: number[] = [];
      room.scene.traverse((object) => {
        const material = (object as Mesh).material as MeshBasicMaterial | undefined;
        if (material?.type === "MeshBasicMaterial" && material.vertexColors && !material.transparent && !(object instanceof InstancedMesh)) panes.push(material.color.b);
      });
      expect(panes).toHaveLength(1);
      return panes[0]!;
    };
    expect(sky(1, 0)).toBeGreaterThan(sky(0.35, 0));
    expect(sky(0.35, 0)).toBeGreaterThan(sky(0, 0));
    expect(sky(0.35, 1)).toBe(sky(0.35, 0));
    disposeScene(room.scene);
  });

  // The house has no ceiling, so a pendant's canopy threw its shadow on the floor as a blot.
  it("casts no shadow from a ceiling light's canopy, while the furniture still casts one", () => {
    const pendant = { channelIndex: 0, x: 0, y: 0, z: 0.9, zOrigin: "bridge" as const };
    const room = buildRoomScene({ ...furnished, hueChannels: [pendant] }, { ...OPTIONS, lampFamilies: new Map([[0, "pendant"]]) });
    const meshes: Mesh[] = [];
    room.scene.traverse((object) => {
      if (object instanceof Mesh && !(object instanceof InstancedMesh)) meshes.push(object);
    });
    const top = (mesh: Mesh) => new Box3().setFromBufferAttribute(mesh.geometry.getAttribute("position") as never).max.y;
    const ceiling = DEFAULT_ROOM_MAP.dimensions.heightMeters ?? 2.5;
    const canopy = meshes.find((mesh) => !mesh.castShadow && Math.abs(top(mesh) - ceiling) < 0.01);
    expect(canopy).toBeDefined();
    expect(meshes.filter((mesh) => mesh.castShadow && top(mesh) > 0.3 && top(mesh) < 1.5).length).toBeGreaterThan(0);
    disposeScene(room.scene);
  });

  it("draws the same number of objects for two lamps as for twelve", () => {
    // Lamps near no wall, so neither set adds a wall wash the other lacks.
    const lamp = (i: number) => ({ channelIndex: i, x: (i % 4) * 0.1 - 0.15, y: Math.floor(i / 4) * 0.1 - 0.1, z: 0.3, zOrigin: "bridge" as const });
    const two = drawables({ ...furnished, hueChannels: [0, 1].map(lamp) });
    const twelve = drawables({ ...furnished, hueChannels: Array.from({ length: 12 }, (_, i) => lamp(i)) });
    expect(twelve).toBe(two);
  });
});

describe("buildRoomScene — wall washes", () => {
  it("hides a wall's wash while that wall is cut, and shows it again after", () => {
    // Only a lamp past the real lights' count washes a wall: the seventh, against the TV wall.
    const middle = Array.from({ length: LAMP_LIGHTS }, (_, i) => ({ channelIndex: i, x: i * 0.05, y: 0, z: 0, zOrigin: "bridge" as const }));
    const hueChannels = [...middle, { channelIndex: LAMP_LIGHTS, x: 0, y: 0.95, z: 0, zOrigin: "bridge" as const }];
    const room = buildRoomScene({ ...DEFAULT_ROOM_MAP, hueChannels }, OPTIONS);
    // Pools and washes are both instanced planes, the pool added first.
    const instances: InstancedMesh[] = [];
    room.scene.traverse((object) => {
      if (object instanceof InstancedMesh && object.geometry.type === "PlaneGeometry") instances.push(object);
    });
    const scaleOf = (mesh: InstancedMesh) => {
      const m = new Matrix4();
      mesh.getMatrixAt(0, m);
      return new Vector3().setFromMatrixScale(m).x;
    };
    expect(instances).toHaveLength(2);
    const wash = instances[1] as InstancedMesh;
    const visible = scaleOf(wash);
    expect(visible).toBeGreaterThan(0);

    // The camera on the TV wall's outer side looks through it: that wall is cut.
    expect(room.cutWalls(new Vector3(0, 0, -1))).toBe(true);
    expect(scaleOf(wash)).toBe(0);
    expect(room.cutWalls(new Vector3(0, 0, 1))).toBe(true);
    expect(scaleOf(wash)).toBeCloseTo(visible, 6);
    disposeScene(room.scene);
  });
});

describe("disposeScene", () => {
  it("frees every geometry, material, texture, instance buffer and shadow map once", () => {
    const { scene } = buildRoomScene(furnished, OPTIONS);
    const geometries = new Set<BufferGeometry>();
    const materials = new Set<Material>();
    const textures = new Set<Texture>();
    const instanced: InstancedMesh[] = [];
    const lights: DirectionalLight[] = [];
    scene.traverse((object) => {
      const { geometry, material } = object as { geometry?: BufferGeometry; material?: Material };
      if (geometry) geometries.add(geometry);
      if (material) {
        materials.add(material);
        const map = (material as { map?: Texture | null }).map;
        if (map) textures.add(map);
      }
      if (object instanceof InstancedMesh) instanced.push(object);
      if (object instanceof DirectionalLight) lights.push(object);
    });
    const spies = [...geometries, ...materials, ...textures].map((item) => vi.spyOn(item, "dispose"));
    const instanceSpies = instanced.map((mesh) => vi.spyOn(mesh, "dispose"));
    const shadowSpies = lights.map((light) => vi.spyOn(light.shadow, "dispose"));

    disposeScene(scene);

    expect(instanced.length).toBeGreaterThan(0);
    expect(lights.length).toBeGreaterThan(0);
    for (const spy of [...spies, ...instanceSpies, ...shadowSpies]) expect(spy).toHaveBeenCalledTimes(1);
    expect(scene.children).toHaveLength(0);
  });
});

describe("buildRoomScene — an outline that is not a rectangle", () => {
  // A 4 × 4 m room with its back-right quarter cut away.
  const L = [
    { x: 0, y: 0 },
    { x: 4, y: 0 },
    { x: 4, y: 2 },
    { x: 2, y: 2 },
    { x: 2, y: 4 },
    { x: 0, y: 4 },
  ];
  const room: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 4, depthMeters: 4, heightMeters: 2.5 } };
  const walls = (scene: { traverse: (fn: (o: unknown) => void) => void }) => {
    const found: Mesh[] = [];
    // A held zone's box is a box too, kept in the overlay.
    const overlaid = (o: Object3D | null): boolean => !!o && (o.userData[OVERLAY] === true || overlaid(o.parent));
    scene.traverse((o) => {
      if (o instanceof Mesh && o.geometry instanceof BoxGeometry && !overlaid(o)) found.push(o);
    });
    return found;
  };

  it("stands a wall on every edge, and none inside the room at the corner it turns in at", () => {
    const rectangle = buildRoomScene(room, OPTIONS);
    expect(walls(rectangle.scene)).toHaveLength(4);
    disposeScene(rectangle.scene);

    const shaped = buildRoomScene({ ...room, footprint: L }, OPTIONS);
    const built = walls(shaped.scene);
    expect(built).toHaveLength(6);
    // The inner corner is the scene's origin; the wall along x that ends there must not reach past
    // it into the room (x < 0 at z just above 0).
    for (const wall of built) {
      wall.geometry.computeBoundingBox();
      const box = wall.geometry.boundingBox!.clone().translate(wall.position);
      const intoRoom = box.min.x < -0.001 && box.max.x > -0.001 && box.min.z < 0.05 && box.max.z > 0.0005 && box.max.z < 0.2;
      expect(intoRoom).toBe(false);
    }
    disposeScene(shaped.scene);
  });
});

describe("buildRoomScene — picking and the selection mark", () => {
  it("offers every light, piece and the screen to a click, by its room map id", () => {
    const room = buildRoomScene(furnished, OPTIONS);
    expect(room.pickables.map((p) => p.id).sort()).toEqual(["furniture-chair", "furniture-sofa", "hue-0", "hue-1", "tv"]);
    expect(room.pickables.find((p) => p.id === "furniture-chair")?.angle).toBeCloseTo(Math.PI / 2);
    disposeScene(room.scene);
  });

  it("offers the house's own lights to a click too, stored where they hang", () => {
    const lit = { ...furnished, structures: [{ id: "lamp", kind: "light" as const, x: 2, y: 2, fixture: "pendant" as const }] };
    const room = buildRoomScene(lit, OPTIONS);
    const lamp = room.pickables.find((p) => p.id === "decor-lamp");
    expect(lamp).toMatchObject({ kind: "light", rises: true });
    expect(lamp?.stored?.x).toBeCloseTo(2 - lit.dimensions.widthMeters / 2);
    disposeScene(room.scene);
  });

  // A Play bar's glow sits off its mount: a carry landed at the glow walked it 2 cm a time.
  it("says where a one-sided lamp is stored, apart from the glow it is picked by", () => {
    const bar = [{ channelIndex: 0, x: 0.2, y: 0, z: 0.3, zOrigin: "bridge" as const }];
    const room = buildRoomScene({ ...furnished, hueChannels: bar }, { ...OPTIONS, lampFamilies: new Map([[0, "playBar" as const]]) });
    const lamp = room.pickables.find((p) => p.id === "hue-0")!;
    const point = hueChannelScenePoint(bar[0]!, furnished.zones, furnished.dimensions, tvMountHeight(furnished.tvAnchor, furnished.dimensions));
    expect(lamp.stored?.x).toBeCloseTo(point.x);
    expect(lamp.stored?.z).toBeCloseTo(point.z);
    expect(Math.hypot(lamp.centre.x - point.x, lamp.centre.z - point.z)).toBeGreaterThan(0.01);
    disposeScene(room.scene);
  });

  // A strip was listed in the dock and could be picked nowhere in the room.
  it("offers a strip behind the screen at the screen, and one along a wall where it runs", () => {
    const strips = [
      { stripId: "behind", startX: furnished.tvAnchor!.x, startY: furnished.tvAnchor!.y, endX: furnished.tvAnchor!.x + furnished.tvAnchor!.width, endY: furnished.tvAnchor!.y, ledCount: 60 },
      { stripId: "wall", startX: 0.2, startY: 3.5, endX: 2.2, endY: 3.5, ledCount: 60 },
    ];
    const room = buildRoomScene({ ...furnished, usbStrips: strips }, OPTIONS);
    const ids = room.pickables.map((p) => p.id);
    expect(ids).toContain("usb-behind");
    expect(ids).toContain("usb-wall");
    const behind = room.pickables.find((p) => p.id === "usb-behind")!;
    const tv = room.pickables.find((p) => p.id === "tv")!;
    expect(behind.centre).toEqual(tv.centre);
    disposeScene(room.scene);
  });

  it("shapes the strip behind the screen by the layout saved for its port, and carries it with the screen", () => {
    const tv = furnished.tvAnchor!;
    const own: UsbStripPlacement = { stripId: "s", portName: "COM3", startX: tv.x, startY: 0.05, endX: tv.x + tv.width, endY: 0.05, ledCount: 100 };
    const layout: LedCalibrationConfig = { counts: { top: 32, right: 18, bottom: 32, left: 18 }, bottomMissing: 0, cornerOwnership: "horizontal", visualPreset: "subtle", startAnchor: "top-start", direction: "cw", totalLeds: 100 };
    const saved = (portName: string): LedStrip[] => [{ id: "x", enabled: true, transport: { kind: "serial", portName }, hardware: {}, layout }];
    const chips = (scene: Object3D) => {
      let n = 0;
      scene.traverse((o) => (n += o instanceof InstancedMesh && !o.userData[OVERLAY] ? o.count : 0));
      return n;
    };
    const config = { ...furnished, hueChannels: [], usbStrips: [own] };
    const bare = buildRoomScene(config, OPTIONS);
    const other = buildRoomScene(config, { ...OPTIONS, strips: saved("COM9") });
    const room = buildRoomScene(config, { ...OPTIONS, strips: saved("COM3") });
    expect([bare, other, room].map(({ scene }) => chips(scene))).toEqual([0, 0, 100]);
    const lifted = room.lift(TV_ANCHOR_OBJECT_ID)!;
    const carried = room.scene.children.find((child) => child instanceof Group && chips(child) === 100)!;
    lifted.moveTo(0, 0);
    expect(carried.position.x).toBeCloseTo(0);
    lifted.restore();
    for (const { scene } of [bare, other, room]) disposeScene(scene);
  });

  it("draws what LED Setup leaves over of a strip that hangs elsewhere without light, in the hand too", () => {
    const own: UsbStripPlacement = { stripId: "s", portName: "COM3", startX: 0.5, startY: 1, endX: 2.5, endY: 1, ledCount: 9 };
    const layout: LedCalibrationConfig = { counts: { top: 32, right: 18, bottom: 32, left: 18 }, bottomMissing: 0, cornerOwnership: "horizontal", visualPreset: "subtle", startAnchor: "top-start", direction: "cw", totalLeds: 100 };
    const strips: LedStrip[] = [{ id: "x", enabled: true, transport: { kind: "serial", portName: "COM3" }, hardware: {}, layout, tape: { leds: 160 } }];
    const laid = { ...own, ledCount: 160 };
    const room = buildRoomScene({ ...furnished, tvAnchor: undefined, hueChannels: [], usbStrips: [laid] }, { ...OPTIONS, strips });
    const counts = () => {
      const found: [number, boolean][] = [];
      room.scene.traverseVisible((o) => {
        if (o instanceof InstancedMesh) found.push([o.count, o.layers.isEnabled(BLOOM_LAYER)]);
      });
      return found;
    };
    room.setPixelsPerMetre(5000);
    expect(counts()).toEqual([[100, true], [60, false]]);
    room.holdStrip("usb-s", { ...laid, endX: 2.6 });
    room.setPixelsPerMetre(5000);
    expect(counts()).toEqual([[100, true], [60, false]]);
    disposeScene(room.scene);
  });

  // A ring as wide as the screen was drawn round it, and another on the floor.
  it("shows a selected strip through the screen it is behind, and rings nothing", () => {
    const tv = furnished.tvAnchor!;
    const own: UsbStripPlacement = { stripId: "s", portName: "COM3", startX: tv.x, startY: 0.05, endX: tv.x + tv.width, endY: 0.05, ledCount: 100 };
    const layout: LedCalibrationConfig = { counts: { top: 32, right: 18, bottom: 32, left: 18 }, bottomMissing: 0, cornerOwnership: "horizontal", visualPreset: "subtle", startAnchor: "top-start", direction: "cw", totalLeds: 100 };
    const strips: LedStrip[] = [{ id: "x", enabled: true, transport: { kind: "serial", portName: "COM3" }, hardware: {}, layout }];
    const marks = (scene: Scene) => {
      const seen = { ring: false, frames: 0, through: 0 };
      scene.traverseVisible((o) => {
        if (!(o instanceof Mesh)) return;
        if (o.geometry instanceof RingGeometry) seen.ring = true;
        if (o.geometry.name === "floorBand") seen.frames += 1;
        if ((o.material as Material).depthTest === false && o.userData[OVERLAY] && !(o.geometry instanceof RingGeometry)) seen.through += 1;
      });
      return seen;
    };
    const room = buildRoomScene({ ...furnished, usbStrips: [own] }, { ...OPTIONS, strips });
    expect(room.showThrough(0.5)).toBe(false);
    expect(room.select("usb-s")).toBe(true);
    expect(marks(room.scene)).toEqual({ ring: false, frames: 0, through: expect.toSatisfy((n: number) => n >= 4) });
    expect(room.showThrough(0.5)).toBe(true);
    expect(room.select("usb-s")).toBe(false);
    expect(room.select("tv")).toBe(true);
    expect(marks(room.scene)).toMatchObject({ frames: 1, through: 0 });
    // With no layout there is no shape to show: the screen is framed, as it is for itself.
    const bare = buildRoomScene({ ...furnished, usbStrips: [own] }, OPTIONS);
    bare.select("usb-s");
    expect(marks(bare.scene)).toEqual({ ring: false, frames: 1, through: 0 });
    const frame = () => {
      let box = new Box3();
      bare.scene.traverseVisible((o) => {
        if (o instanceof Mesh && o.geometry.name === "floorBand") box = new Box3().setFromObject(o);
      });
      return box;
    };
    const round = frame();
    bare.select("tv");
    expect(round).toEqual(frame());
    for (const { scene } of [room, bare]) disposeScene(scene);
  });

  // It was taken for the monitor's light for lying within a metre of it, and drawn nowhere.
  it("draws a strip along the desk's front edge where it lies, and lights no wall for it", () => {
    const config: RoomMapConfig = {
      ...DEFAULT_ROOM_MAP,
      furniture: [{ id: "desk", type: "table", variant: "desk", x: 1, y: 0, width: 1.6, height: 0.75 }],
      tvAnchor: { x: 1.5, y: 0.16, width: 0.6, height: 0.05, screenKind: "monitor" },
      usbStrips: [{ stripId: "edge", portName: "COM3", startX: 1, startY: 0.76, endX: 2.6, endY: 0.76, ledCount: 96, ledsPerMeter: 60, mountHeightMeters: 0.7 }],
    };
    const room = buildRoomScene(config, OPTIONS);
    const tape = stripBar(room.scene)!;
    expect(new Vector3().setFromMatrixPosition(tape.matrixWorld)).toMatchObject({ y: expect.closeTo(0.7), z: expect.closeTo(0.76 - config.dimensions.depthMeters / 2) });
    expect(room.pickables.find((p) => p.id === "usb-edge")).toMatchObject({ line: true });
    disposeScene(room.scene);
  });

  it("moves the mark without adding to the scene, and reports only a change", () => {
    const room = buildRoomScene(furnished, OPTIONS);
    const count = () => {
      let n = 0;
      room.scene.traverse(() => (n += 1));
      return n;
    };
    expect(room.select("hue-0")).toBe(true);
    const marked = count();
    expect(room.select("hue-0")).toBe(false);
    expect(room.select("furniture-sofa")).toBe(true);
    expect(count()).toBe(marked);
    expect(room.select("furniture-gone")).toBe(true);
    expect(room.select(null)).toBe(false);
    disposeScene(room.scene);
  });

  it("frees the floor outline a selection made, with the scene", () => {
    const room = buildRoomScene(furnished, OPTIONS);
    room.select("furniture-sofa");
    const outlines: BufferGeometry[] = [];
    room.scene.traverse((o) => {
      if (o instanceof Mesh && o.geometry.name === "floorBand") outlines.push(o.geometry);
    });
    expect(outlines).toHaveLength(1);
    const dispose = vi.spyOn(outlines[0]!, "dispose");
    disposeScene(room.scene);
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});

describe("buildRoomScene — mood", () => {
  // The TV's backlight went dark with the lights while a strip along a wall stayed lit.
  it("puts a strip along a wall out with the lamps, and lights it in their colour", () => {
    const config: RoomMapConfig = {
      ...DEFAULT_ROOM_MAP,
      tvAnchor: undefined,
      usbStrips: [{ stripId: "wall", startX: 0.5, startY: 3.5, endX: 3.5, endY: 3.5, ledCount: 60 }],
    };
    const room = buildRoomScene(config, OPTIONS);
    const bar = stripBar(room.scene);
    expect(bar).toBeDefined();
    const colour = () => (bar!.material as MeshBasicMaterial).color;
    room.setMood(0xff0000, { level: 1, ambient: 1, strip: 1, daylight: 0.35 });
    expect(colour().getHex()).toBe(0xff0000);
    room.setMood(0xff0000, { level: 0, ambient: 0, strip: 0, daylight: 0.35 });
    expect(colour().r).toBeLessThan(0.1);
    disposeScene(room.scene);
  });

  it("leaves a strip that cannot be lit dark whatever runs, one shaped in the hand too, and lights it once it can", () => {
    const strip: UsbStripPlacement = { stripId: "wall", startX: 0.5, startY: 3.5, endX: 3.5, endY: 3.5, ledCount: 60 };
    const room = buildRoomScene({ ...DEFAULT_ROOM_MAP, tvAnchor: undefined, usbStrips: [strip, { ...strip, stripId: "out", startY: 2, endY: 2 }] }, OPTIONS);
    const reds = () => {
      const found: number[] = [];
      const seen = new Set<unknown>();
      room.scene.traverseVisible((o) => {
        if (!(o instanceof Mesh) || o instanceof InstancedMesh || o.geometry.type !== "BoxGeometry" || !(o.material instanceof MeshBasicMaterial) || o.material.toneMapped || seen.has(o.material)) return;
        seen.add(o.material);
        found.push(o.material.color.r);
      });
      return found.sort();
    };
    room.setMood(0xff0000, { level: 1, ambient: 1, strip: 1, daylight: 0.35 });
    expect(reds()).toEqual([1, 1]);
    room.setUnlit(new Set(["usb-out"]));
    expect(reds()).toEqual([expect.closeTo(0.02, 1), 1]);
    room.holdStrip("usb-out", { ...strip, stripId: "out", startY: 2.2, endY: 2.2 });
    room.setMood(0xff0000, { level: 1, ambient: 1, strip: 1, daylight: 0.4 });
    expect(reds()).toEqual([expect.closeTo(0.02, 1), 1]);
    room.setUnlit(new Set());
    expect(reds()).toEqual([1, 1]);
    disposeScene(room.scene);
  });

  it("puts out what the screen's strip throws when that cannot be lit, and no other strip's", () => {
    const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, tvAnchor: { x: 1, y: 0, width: 1.4, height: 0.05, backlightStripId: "own" }, usbStrips: [{ stripId: "own", startX: 1, startY: 0.02, endX: 2.4, endY: 0.02, ledCount: 60 }] };
    const room = buildRoomScene(config, OPTIONS);
    const thrown = () => {
      let strip = Number.NaN;
      room.scene.traverse((o) => {
        if (!(o instanceof Mesh)) return;
        const material = [o.material].flat()[0] as MeshBasicMaterial;
        if (!material.customProgramCacheKey().startsWith("lm-screen")) return;
        const shader = { uniforms: {} as Record<string, { value: { w: number } }>, vertexShader: "", fragmentShader: "" };
        material.onBeforeCompile(shader as never, null as never);
        strip = shader.uniforms.lmStrip!.value.w;
      });
      return strip;
    };
    room.setMood(0xff0000, { level: 1, ambient: 1, strip: 1, daylight: 0.35 });
    room.setUnlit(new Set(["usb-other"]));
    expect(thrown()).toBe(1);
    room.setUnlit(new Set(["usb-own"]));
    expect(thrown()).toBe(0);
    disposeScene(room.scene);
  });

  // A strip read as a 2 cm beam with a ring round half the room; the tape is a centimetre wide.
  it("draws a strip a centimetre wide: at the skirting on a wall, flat on the floor away from one, at its own height when set", () => {
    const at = (strip: Partial<UsbStripPlacement>) => {
      const room = buildRoomScene(
        { ...DEFAULT_ROOM_MAP, tvAnchor: undefined, usbStrips: [{ stripId: "s", startX: 1, startY: 0.05, endX: 3, endY: 0.05, ledCount: 60, ...strip }] },
        OPTIONS,
      );
      const bar = stripBar(room.scene)!;
      const { height, depth } = (bar.geometry as BoxGeometry).parameters;
      const result = { y: bar.getWorldPosition(new Vector3()).y, thickest: Math.max(height, depth) };
      disposeScene(room.scene);
      return result;
    };
    expect(at({})).toEqual({ y: 0.08, thickest: 0.012 });
    expect(at({ startY: 2, endY: 2 }).y).toBeLessThan(0.01);
    expect(at({ mountHeightMeters: 2.2 }).y).toBeCloseTo(2.2);
    expect(at({ mountHeightMeters: 9 }).y).toBeLessThan(DEFAULT_ROOM_MAP.dimensions.heightMeters);
  });
});

describe("buildRoomScene — the strips' own colours", () => {
  const strip: UsbStripPlacement = { stripId: "a", startX: 0.5, startY: 3.5, endX: 3.5, endY: 3.5, ledCount: 60 };
  const config: RoomMapConfig = {
    ...DEFAULT_ROOM_MAP,
    tvAnchor: { x: 1, y: 0, width: 1.4, height: 0.05, backlightStripId: "tv" },
    usbStrips: [strip, { ...strip, stripId: "b", startY: 2, endY: 2 }, { stripId: "tv", startX: 1, startY: 0.02, endX: 2.4, endY: 0.02, ledCount: 60 }],
  };
  const red = Uint8Array.from([255, 0, 0]);
  const blue = Uint8Array.from([0, 0, 255]);
  type Read = Record<string, { value: number }>;
  /** What each strip's paint reads its own colours by, in the room's order. */
  const reads = (room: ReturnType<typeof buildRoomScene>) => {
    const found = new Map<number, Read>();
    room.scene.traverse((o) => {
      const material = o instanceof Mesh ? ([o.material].flat()[0] as Material) : null;
      if (!material || material.customProgramCacheKey() !== "lm-live") return;
      const shader = { uniforms: {} as Read, vertexShader: "", fragmentShader: "" };
      material.onBeforeCompile(shader as never, null as never);
      found.set(shader.uniforms.lmRow!.value, shader.uniforms);
    });
    return [...found.entries()].sort(([a], [b]) => a - b).map(([, uniforms]) => ({ own: uniforms.lmOwn!.value, gain: uniforms.lmGain!.value }));
  };

  it("draws each strip that has them in its own, and leaves the others the mode's", () => {
    const room = buildRoomScene(config, OPTIONS);
    expect(reads(room).map(({ own }) => own)).toEqual([0, 0]);
    expect(room.setLive(new Map([["usb-b", red]]), 0.4, 1)).toBe(true);
    expect(reads(room)).toEqual([{ own: 0, gain: 1 }, { own: 0.4, gain: 1 }]);
    room.setLive(new Map([["usb-b", red]]), 1, 0.5);
    expect(reads(room)[1]).toEqual({ own: 1, gain: 0.5 });
    disposeScene(room.scene);
  });

  it("says a picture that repeats itself changes nothing, and builds nothing for one that does not", () => {
    const room = buildRoomScene(config, OPTIONS);
    const parts = () => {
      const found: unknown[] = [];
      room.scene.traverse((o) => found.push(o, (o as Mesh).geometry, (o as Mesh).material));
      return found;
    };
    const before = parts();
    room.setLive(new Map([["usb-a", red], ["usb-tv", red]]), 1, 1);
    expect(room.setLive(new Map([["usb-a", red.slice()], ["usb-tv", red.slice()]]), 1, 1)).toBe(false);
    expect(room.setLive(new Map([["usb-a", blue], ["usb-tv", red]]), 1, 1)).toBe(true);
    expect(room.setLive(new Map([["usb-a", blue], ["usb-tv", blue]]), 1, 1)).toBe(true);
    expect(parts()).toEqual(before);
    disposeScene(room.scene);
  });

  it("leaves a strip that cannot be lit dark, whatever comes for it", () => {
    const room = buildRoomScene(config, OPTIONS);
    room.setLive(new Map([["usb-a", red], ["usb-b", red]]), 1, 1);
    room.setUnlit(new Set(["usb-a"]));
    expect(reads(room).map(({ own }) => own)).toEqual([0, 1]);
    room.setLive(new Map([["usb-a", blue], ["usb-b", blue]]), 1, 1);
    expect(reads(room).map(({ own }) => own)).toEqual([0, 1]);
    room.setUnlit(new Set());
    expect(reads(room).map(({ own }) => own)).toEqual([1, 1]);
    disposeScene(room.scene);
  });

  // They are read by shaders alone, so nothing that walks the materials finds them.
  it("frees the pictures it read them from", () => {
    const room = buildRoomScene(config, OPTIONS);
    const textures = room.scene.userData.textures as Texture[];
    expect(textures).toHaveLength(2);
    const spies = textures.map((texture) => vi.spyOn(texture, "dispose"));
    disposeScene(room.scene);
    for (const spy of spies) expect(spy).toHaveBeenCalledOnce();
  });
});

describe("buildRoomScene — bent strips", () => {
  // A strip folded round a desk corner was drawn straight from its start to its end.
  it("draws a tape per leg with the LEDs shared out by length, and picks it as one strip on its legs", () => {
    const strip: UsbStripPlacement = { stripId: "bent", startX: 1, startY: 2, endX: 2, endY: 3, corners: [{ x: 3, y: 2 }], ledCount: 90 };
    const room = buildRoomScene({ ...DEFAULT_ROOM_MAP, tvAnchor: undefined, usbStrips: [strip] }, OPTIONS);
    const chips: InstancedMesh[] = [];
    room.scene.traverse((o) => {
      if (o instanceof InstancedMesh && (o.material as MeshBasicMaterial).toneMapped === false) chips.push(o);
    });
    // 2 m then √2 m: 90 LEDs at a 3.41 m run fall 53 and 37.
    expect(chips.map((c) => c.count)).toEqual([53, 37]);
    const picked = room.pickables.filter((p) => p.id === "usb-bent");
    expect(picked).toHaveLength(1);
    expect(picked[0]!.legs).toHaveLength(2);
    disposeScene(room.scene);
  });
});

describe("buildRoomScene — a strip with heights", () => {
  const room = { ...DEFAULT_ROOM_MAP, tvAnchor: undefined, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.6 } };
  /** Up a wall, 1 m along it and down again. */
  const frame = (at: (along: number) => { x: number; y: number }, over: Partial<UsbStripPlacement> = {}): UsbStripPlacement => {
    const [a, b] = [at(1), at(2)];
    return { stripId: "door", startX: a.x, startY: a.y, corners: [a, b], endX: b.x, endY: b.y, mountHeightMeters: 0, rises: [2.1, 2.1, 0], ledCount: 156, ledsPerMeter: 30, ...over };
  };
  const onTv = frame((x) => ({ x, y: 0.01 }));
  const pickOf = (scene: ReturnType<typeof buildRoomScene>, id = "usb-door") => scene.pickables.find((p) => p.id === id)!;
  const shown = (scene: Scene) => {
    const tapes: InstancedMesh[] = [];
    scene.traverseVisible((o) => {
      if (o instanceof InstancedMesh) tapes.push(o);
    });
    return tapes.length;
  };

  it("is carried up and down with ⇧, one behind the screen is not", () => {
    const { tvAnchor: tv } = furnished;
    const behind = { stripId: "behind", startX: tv!.x, startY: tv!.y, endX: tv!.x + tv!.width, endY: tv!.y, ledCount: 60 };
    const scene = buildRoomScene({ ...furnished, usbStrips: [behind, onTv] }, OPTIONS);
    expect(pickOf(scene).rises).toBe(true);
    expect(pickOf(scene, "usb-behind").rises).toBeUndefined();
  });

  it("keeps the walls standing over it", () => {
    const top = (usbStrips: UsbStripPlacement[]) => {
      const heights: number[] = [];
      buildRoomScene({ ...room, usbStrips }, OPTIONS).scene.traverse((o) => {
        if (o instanceof Mesh && o.receiveShadow) heights.push(o.scale.y);
      });
      return Math.max(...heights);
    };
    const level = { ...onTv, rises: undefined, mountHeightMeters: 0.5 };
    expect(top([level])).toBeCloseTo(2.6 * 0.7, 1);
    expect(top([onTv])).toBeCloseTo(2.2, 1);
  });

  // The lit frame hung in the air before the desk, its wall and its door cut down to 20 cm.
  it("goes with a wall that is cut away, and comes back with it", () => {
    const right = frame((y) => ({ x: 4.99, y }));
    const scene = buildRoomScene({ ...room, usbStrips: [right] }, OPTIONS);
    scene.setPixelsPerMetre(2000);
    const all = shown(scene.scene);
    expect(all).toBeGreaterThan(0);
    const from = { origin: { x: 0, y: 1, z: -1 }, direction: { x: 1, y: 0, z: 0 } };
    scene.cutWalls(new Vector3(-1, 0.6, 0).normalize());
    expect(shown(scene.scene)).toBe(all);
    expect(pickObject(from, scene.pickables)).toBe("usb-door");
    scene.cutWalls(new Vector3(1, 0.6, 0).normalize());
    expect(shown(scene.scene)).toBe(0);
    expect(pickObject(from, scene.pickables)).toBeNull();
    scene.cutWalls(new Vector3(-1, 0.6, 0).normalize());
    expect(shown(scene.scene)).toBe(all);
  });

  it("loses only the runs on that wall, and none a cut wall still covers", () => {
    const round: UsbStripPlacement = { stripId: "door", startX: 4.99, startY: 2, corners: [{ x: 4.99, y: 0.01 }], endX: 3, endY: 0.01, mountHeightMeters: 1.5, ledCount: 120 };
    const skirting: UsbStripPlacement = { stripId: "low", startX: 4.99, startY: 1, endX: 4.99, endY: 3, ledCount: 60 };
    const scene = buildRoomScene({ ...room, usbStrips: [round, skirting] }, OPTIONS);
    scene.cutWalls(new Vector3(1, 0.6, 0).normalize());
    expect(pickOf(scene).legs!.map((leg) => leg.hidden ?? false)).toEqual([true, false]);
    expect(pickOf(scene).hidden).toBeUndefined();
    expect(pickOf(scene, "usb-low").hidden).toBeUndefined();
    const single = buildRoomScene({ ...room, usbStrips: [{ ...skirting, mountHeightMeters: 1.4 }] }, OPTIONS);
    single.cutWalls(new Vector3(1, 0.6, 0).normalize());
    expect(pickOf(single, "usb-low").hidden).toBe(true);
  });

  // The desk stood there without the strip along its back edge, in rooms saved long before heights too.
  it("keeps a run a piece of furniture carries when its wall is cut away", () => {
    const right = (from: number, to: number, over: Partial<UsbStripPlacement> = {}): UsbStripPlacement => ({ stripId: "level", startX: 4.97, startY: from, endX: 4.97, endY: to, mountHeightMeters: 0.73, ledCount: 90, ...over });
    /** `depth` out from the right wall and `along` it, its back to that wall. */
    const against = (type: "table" | "storage" | "bed" | "plant", variant: "desk" | "sideboard" | "bookshelf" | undefined, along: number, depth: number, rotation = 90) =>
      ({ id: "piece", type, ...(variant && { variant }), x: 5 - depth / 2 - along / 2, y: 1 - depth / 2, width: along, height: depth, rotation, label: "" }) as RoomMapConfig["furniture"][number];
    const desk = against("table", "desk", 1.6, 0.75);
    const hiddenWith = (strips: UsbStripPlacement[], furniture: RoomMapConfig["furniture"]) => {
      const scene = buildRoomScene({ ...room, furniture, usbStrips: strips }, OPTIONS);
      scene.cutWalls(new Vector3(1, 0.6, 0).normalize());
      return strips.map(({ stripId }) => {
        const pick = pickOf(scene, `usb-${stripId}`);
        return pick.legs ? pick.legs.map((leg) => leg.hidden ?? false) : (pick.hidden ?? false);
      });
    };
    const beside = frame((y) => ({ x: 4.99, y: y + 1 }));
    expect(hiddenWith([right(0.25, 1.75), beside], [desk])).toEqual([false, [true, true, true]]);
    expect(hiddenWith([right(0.25, 1.75)], [])).toEqual([true]);
    // Over the desk's top it hangs on the wall, as does one that only starts at the desk.
    expect(hiddenWith([right(0.25, 1.75, { mountHeightMeters: 1.1 })], [desk])).toEqual([true]);
    expect(hiddenWith([right(1.5, 3.5)], [desk])).toEqual([true]);
    expect(hiddenWith([right(0.25, 1.75, { mountHeightMeters: 0.815 })], [against("storage", "sideboard", 1.6, 0.42)])).toEqual([false]);
    // Along the front of a shelf no deeper than a wall's reach, just off it.
    expect(hiddenWith([right(0.6, 1.4, { startX: 4.785, endX: 4.785, mountHeightMeters: 1.4 })], [against("storage", "bookshelf", 1, 0.2)])).toEqual([false]);
    // A bed is as high as its headboard only there; a plant carries nothing.
    expect(hiddenWith([right(0.3, 1.7, { mountHeightMeters: 0.9 })], [against("bed", undefined, 1.6, 2, -90)])).toEqual([false]);
    expect(hiddenWith([right(0.3, 1.7, { mountHeightMeters: 0.9 })], [against("bed", undefined, 1.6, 2)])).toEqual([true]);
    expect(hiddenWith([right(0.8, 1.2)], [against("plant", undefined, 0.6, 0.6)])).toEqual([true]);
  });

  it("keeps a run along the unit drawn under the TV when the TV's wall is cut away", () => {
    const tvAnchor = { x: 1.8, y: 0.05, width: 1.4, height: 0.1, mountHeightMeters: 1.3, backlightStripId: null };
    const under: UsbStripPlacement = { stripId: "level", startX: 1.8, startY: 0.05, endX: 3.2, endY: 0.05, mountHeightMeters: 0.44, ledCount: 60 };
    const scene = buildRoomScene({ ...room, tvAnchor, furniture: [], usbStrips: [under] }, OPTIONS);
    scene.cutWalls(new Vector3(0, 0.6, -1).normalize());
    expect(pickOf(scene, "usb-level").hidden).toBeUndefined();
  });
});

/** The strip's lit line, the far view's whole strip. */
function stripBar(scene: Scene): Mesh | undefined {
  let found: Mesh | undefined;
  scene.updateMatrixWorld(true);
  scene.traverse((object) => {
    if (found || !(object instanceof Mesh) || object instanceof InstancedMesh || !(object.geometry instanceof BoxGeometry)) return;
    const { width, height } = object.geometry.parameters;
    if (width >= 1 && height <= 0.02 && (object.material as MeshBasicMaterial).toneMapped === false) found = object;
  });
  return found;
}

describe("buildRoomScene — lifting a carried piece", () => {
  const positions = (scene: Scene) => {
    const arrays: Float32Array[] = [];
    scene.traverse((object) => {
      const geometry = (object as Mesh).geometry as BufferGeometry | undefined;
      const position = geometry?.getAttribute("position");
      if (position) arrays.push(Float32Array.from(position.array as Float32Array));
    });
    return arrays;
  };

  it("takes the piece out to follow the pointer, and puts it back as it was", () => {
    const room = buildRoomScene(furnished, OPTIONS);
    const before = positions(room.scene);
    const children = room.scene.children.length;
    const lifted = room.lift(furnitureObjectId("sofa"));
    expect(lifted).not.toBeNull();
    const group = room.scene.children[room.scene.children.length - 1]!;
    const start = new Box3().setFromObject(group).getCenter(new Vector3());
    const centre = roomToScene(2, 2.95, 0, furnished.dimensions);
    expect(start.x).toBeCloseTo(centre.x, 1);
    expect(start.z).toBeCloseTo(centre.z, 1);

    lifted!.moveTo(centre.x + 1, centre.z - 0.5);
    const moved = new Box3().setFromObject(group).getCenter(new Vector3());
    expect(moved.x - start.x).toBeCloseTo(1, 5);
    expect(moved.z - start.z).toBeCloseTo(-0.5, 5);

    lifted!.restore();
    expect(room.scene.children.length).toBe(children);
    expect(positions(room.scene)).toEqual(before);
    disposeScene(room.scene);
  });

  it("carries a desk's monitor with the desk, and a sofa alone", () => {
    const desk = { id: "desk", type: "table" as const, variant: "desk" as const, x: 1, y: 0, width: 1.6, height: 0.7 };
    const config: RoomMapConfig = { ...furnished, furniture: [...furnished.furniture, desk], tvAnchor: { x: 1.5, y: 0.2, width: 0.6, height: 0.05 } };
    const room = buildRoomScene(config, OPTIONS);
    const withDesk = room.lift(furnitureObjectId("desk"));
    expect(withDesk?.riders).toEqual([TV_ANCHOR_OBJECT_ID]);
    withDesk!.restore();
    const sofa = room.lift(furnitureObjectId("sofa"));
    expect(sofa?.riders).toEqual([]);
    sofa!.restore();
    // The inspector slides the desk alone: its monitor stays in the config where it was.
    const alone = room.lift(furnitureObjectId("desk"), false);
    expect(alone?.riders).toEqual([]);
    expect(alone?.pivot).toEqual({ x: expect.any(Number), z: expect.any(Number) });
    alone!.restore();
    disposeScene(room.scene);
  });

  it("carries what stands on a desk or under it with the desk, but nothing locked", () => {
    const desk = { id: "desk", type: "table" as const, variant: "desk" as const, x: 1, y: 0, width: 1.6, height: 0.7 };
    const speaker = { id: "sp", type: "other" as const, variant: "speaker" as const, x: 1.05, y: 0.1, width: 0.17, height: 0.2, rotation: 180 };
    const pc = { id: "pc", type: "other" as const, variant: "computer" as const, x: 2.2, y: 0.1, width: 0.22, height: 0.45, rotation: 180 };
    const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, furniture: [desk, speaker, pc], tvAnchor: { x: 1.5, y: 0.2, width: 0.6, height: 0.05 } };
    const ridersOf = (over: Partial<RoomMapConfig>) => {
      const room = buildRoomScene({ ...config, ...over }, OPTIONS);
      const lifted = room.lift(furnitureObjectId("desk"))!;
      lifted.restore();
      disposeScene(room.scene);
      return lifted.riders;
    };
    expect(ridersOf({})).toEqual([TV_ANCHOR_OBJECT_ID, "furniture-sp", "furniture-pc"]);
    expect(ridersOf({ tvAnchor: { ...config.tvAnchor!, locked: true }, furniture: [desk, { ...speaker, locked: true }, pc] })).toEqual(["furniture-pc"]);
  });

  it("carries a group with whichever of it is taken, a lamp that has nothing to lift included", () => {
    const desk = { id: "desk", type: "table" as const, variant: "desk" as const, x: 1, y: 0, width: 1.6, height: 0.7 };
    const config: RoomMapConfig = { ...furnished, furniture: [...furnished.furniture, desk], tvAnchor: { x: 1.5, y: 0.2, width: 0.6, height: 0.05 } };
    const room = buildRoomScene(config, OPTIONS);
    // The screen's own meshes go back in at the end of the scene, so in no order.
    const drawn = () => positions(room.scene).map((points) => points.join()).sort();
    const before = drawn();
    const [sofa, lamp] = [furnitureObjectId("sofa"), hueChannelObjectId(0)];
    const group = [sofa, furnitureObjectId("desk"), lamp];
    const lifted = room.lift(furnitureObjectId("desk"), true, group)!;
    // What rides on the desk goes too, in the group or not.
    expect(lifted.riders).toEqual([sofa, TV_ANCHOR_OBJECT_ID]);
    lifted.restore();
    const byLamp = room.lift(lamp, true, group)!;
    expect(byLamp.riders).toEqual([sofa, furnitureObjectId("desk"), TV_ANCHOR_OBJECT_ID]);
    byLamp.moveTo(byLamp.pivot.x + 1, byLamp.pivot.z);
    expect(drawn()).not.toEqual(before);
    byLamp.restore();
    expect(drawn()).toEqual(before);
    expect(room.lift(lamp, true, [lamp])).toBeNull();
    disposeScene(room.scene);
  });

  it("marks the rest of a group besides the picked one, each where it is slid to", () => {
    const room = buildRoomScene(furnished, OPTIONS);
    const count = room.scene.children.length;
    const [sofa, lamp] = [furnitureObjectId("sofa"), hueChannelObjectId(0)];
    room.select(TV_ANCHOR_OBJECT_ID);
    expect(room.selectGroup([sofa, lamp])).toBe(true);
    expect(room.selectGroup([sofa, lamp])).toBe(false);
    expect(room.scene.children).toHaveLength(count + 2);
    const mark = room.scene.children[count]!;
    room.shiftMark(0.5, -0.2, sofa);
    expect([mark.position.x, mark.position.z]).toEqual([0.5, -0.2]);
    expect(room.scene.children[count + 1]!.position.x).toBe(0);
    room.selectGroup([lamp]);
    expect(mark.parent).toBeNull();
    room.selectGroup([]);
    expect(room.scene.children).toHaveLength(count);
    disposeScene(room.scene);
  });

  it("stands a speaker on the desk, its shade and its mark with it", () => {
    const desk = { id: "desk", type: "table" as const, variant: "desk" as const, x: 1, y: 0, width: 1.6, height: 0.7 };
    const speaker = { id: "sp", type: "other" as const, variant: "speaker" as const, x: 1.05, y: 0.1, width: 0.17, height: 0.2 };
    const room = buildRoomScene({ ...DEFAULT_ROOM_MAP, furniture: [desk, speaker] }, OPTIONS);
    const box = room.pickables.find((p) => p.id === "furniture-sp")!;
    expect(box.centre.y - box.half[1]).toBeCloseTo(0.755);
    room.select("furniture-sp");
    let mark = 0;
    room.scene.traverse((object) => {
      if ((object as Mesh).geometry?.name === "floorBand") mark = object.position.y;
    });
    expect(mark).toBeGreaterThan(0.755);
    expect(mark).toBeLessThan(0.77);
    disposeScene(room.scene);
  });

  it("moves the screen with its panel, and leaves a lamp to its frame", () => {
    const room = buildRoomScene(furnished, OPTIONS);
    const lifted = room.lift(TV_ANCHOR_OBJECT_ID);
    expect(lifted).not.toBeNull();
    const group = room.scene.children[room.scene.children.length - 1]!;
    let basic = 0;
    group.traverse((object) => {
      if ((object as Mesh).isMesh && ((object as Mesh).material as Material).type === "MeshBasicMaterial") basic += 1;
    });
    expect(basic).toBeGreaterThan(0);
    lifted!.restore();
    expect(room.lift(hueChannelObjectId(0))).toBeNull();
    disposeScene(room.scene);
  });
});

describe("a one-sided light that is turned", () => {
  const turned = (facing: number): RoomMapConfig => ({
    ...furnished,
    hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0, zOrigin: "bridge", fixture: "playBar", facing }],
  });

  it("is picked along its turned body", () => {
    const room = buildRoomScene(turned(90), OPTIONS);
    const bar = room.pickables.find((p) => p.id === hueChannelObjectId(0))!;
    // 12 mm along the depth of the room: within the bar's width once turned, past its depth unturned.
    const down = { origin: { x: bar.centre.x, y: 5, z: bar.centre.z + 0.012 }, direction: { x: 0, y: -1, z: 0 } };
    expect(pickObject(down, [bar], 0)).toBe(bar.id);
    disposeScene(room.scene);
  });

  it("starts its held box turned as it stands", () => {
    const room = buildRoomScene(turned(90), OPTIONS);
    const before = new Set<Object3D>();
    room.scene.traverse((o) => {
      if (!o.visible) before.add(o);
    });
    room.holdLight(hueChannelObjectId(0), roomToScene(2, 1, 1, furnished.dimensions));
    const held = [...before].find((o) => o.visible)!;
    expect(held.rotation.y).toBeCloseTo(-Math.PI / 2, 5);
    disposeScene(room.scene);
  });

  it("takes its turned box along when its zone is held", () => {
    const zone = { id: "a", name: "Z", entertainmentAreaId: "x", centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.2, scaleY: 0.25, scaleZ: 0.4, channelIndices: [0] };
    const config = turned(90);
    const room = buildRoomScene(
      { ...config, zones: [zone], hueChannels: [{ ...config.hueChannels[0]!, zoneId: "a", zoneRelativePosition: { x: 0, y: 0, z: 0 } }] },
      OPTIONS,
    );
    expect(room.scene.getObjectByName("zone-light")!.rotation.y).toBeCloseTo(-Math.PI / 2, 5);
    disposeScene(room.scene);
  });
});

describe("a throw while its facing is held", () => {
  // Off the middle both ways, so each facing reaches a different wall and the fan changes length.
  const bars = (facing: number): RoomMapConfig => ({
    ...furnished,
    hueChannels: [
      { channelIndex: 0, x: -0.4, y: 0.2, z: 0, zOrigin: "bridge", fixture: "playBar", facing },
      { channelIndex: 1, x: 0.5, y: -0.3, z: 0, zOrigin: "bridge", fixture: "playBar", facing: 0 },
    ],
  });
  const open = (facing: number) => {
    const room = buildRoomScene(bars(facing), OPTIONS);
    room.setThrows(1);
    const cones: Mesh[] = [];
    room.scene.traverse((o) => {
      const material = (o as Mesh).material;
      if (material && !Array.isArray(material) && material.customProgramCacheKey() === "lm-beam") cones.push(o as Mesh);
    });
    return { room, cones };
  };
  const aim = (cone: Mesh) => new Vector3(0, -1, 0).applyQuaternion(cone.quaternion);
  const pose = (cone: Mesh) =>
    [...cone.position.toArray(), ...aim(cone).toArray(), ...cone.geometry.getAttribute("position").array].map((v) => Math.round(v * 1e4) / 1e4 + 0);
  const at = roomToScene(1.5, 1.6, 1.25, furnished.dimensions);

  it("turns that light's beam alone, to where the rebuilt room draws it", () => {
    const { room, cones } = open(0);
    const other = pose(cones[1]!);
    const { geometry, material } = cones[0]!;
    expect(aim(cones[0]!).z).toBeLessThan(-0.9);

    room.holdLight(hueChannelObjectId(0), at, 90);
    expect(aim(cones[0]!).x).toBeGreaterThan(0.9);
    expect(pose(cones[1]!)).toEqual(other);
    expect(cones[0]!.geometry).toBe(geometry);
    expect(cones[0]!.material).toBe(material);

    const released = open(90);
    expect(pose(cones[0]!)).toEqual(pose(released.cones[0]!));
    disposeScene(released.room.scene);
    disposeScene(room.scene);
  });

  it("puts the beam back when the hold is dropped, or passes to another light", () => {
    const { room, cones } = open(0);
    const built = pose(cones[0]!);
    room.holdLight(hueChannelObjectId(0), at, 90);
    room.holdLight(hueChannelObjectId(0), null);
    expect(pose(cones[0]!)).toEqual(built);

    room.holdLight(hueChannelObjectId(0), at, 90);
    room.holdLight(hueChannelObjectId(1), at, 180);
    expect(pose(cones[0]!)).toEqual(built);
    expect(aim(cones[1]!).z).toBeGreaterThan(0.9);
    disposeScene(room.scene);
  });
});

describe("a light held by its dock fields", () => {
  // The facing stays stored when the model changes, and an all-round light is drawn without it.
  it("leaves the box of a light with no facing unturned", () => {
    const room = buildRoomScene(furnished, { ...OPTIONS, lampFamilies: new Map([[0, "bulb"]]) });
    const hidden = new Set<Object3D>();
    room.scene.traverse((o) => {
      if (!o.visible) hidden.add(o);
    });
    room.holdLight(hueChannelObjectId(0), roomToScene(2, 1, 1, furnished.dimensions), 90);
    expect([...hidden].find((o) => o.visible)!.rotation.y).toBe(0);
    disposeScene(room.scene);
  });

  it("turns its box to the facing being dragged, so the turn shows before the room is built", () => {
    const room = buildRoomScene(furnished, { ...OPTIONS, lampFamilies: new Map([[0, "playBar"]]) });
    const hidden = new Set<Object3D>();
    room.scene.traverse((o) => {
      if (!o.visible) hidden.add(o);
    });
    const at = roomToScene(2, 1, 1, furnished.dimensions);
    expect(room.holdLight(hueChannelObjectId(0), at, 90)).toBe(true);
    const held = [...hidden].find((o) => o.visible)!;
    expect(held.rotation.y).toBeCloseTo(-Math.PI / 2, 5);
    room.holdLight(hueChannelObjectId(0), at);
    expect(held.rotation.y).toBe(0);
    disposeScene(room.scene);
  });

  // Each is drawn at a height of its own, whatever its stored one says: the box stood where no lamp would.
  it.each([
    { fixture: "ceiling" as const, to: 2, stands: 2.49 },
    { fixture: "tableLamp" as const, to: 2, stands: 0.55 },
    { fixture: "pendant" as const, to: 0.3, stands: 1.25 },
    { fixture: "spot" as const, to: 2.48, stands: 2.496 },
  ])("shows a $fixture held at $to m where the room will draw it", ({ fixture, to, stands }) => {
    const at = (z: number): RoomMapConfig => ({ ...furnished, furniture: [], tvAnchor: undefined, hueChannels: [{ channelIndex: 0, x: 0.9, y: -0.9, z, zOrigin: "user", fixture }] });
    const room = buildRoomScene(at(0), OPTIONS);
    const hidden = new Set<Object3D>();
    room.scene.traverse((o) => {
      if (!o.visible) hidden.add(o);
    });
    const { stored } = room.pickables.find((p) => p.id === hueChannelObjectId(0))!;
    room.holdLight(hueChannelObjectId(0), { ...stored!, y: to });
    const held = [...hidden].find((o) => o.visible)!;
    expect(held.position.y).toBeCloseTo(stands, 3);
    const landed = buildRoomScene(at((to / furnished.dimensions.heightMeters) * 2 - 1), OPTIONS);
    const drawn = landed.pickables.find((p) => p.id === hueChannelObjectId(0))!;
    expect(held.position.toArray()).toEqual([drawn.centre.x, drawn.centre.y, drawn.centre.z].map((v) => expect.closeTo(v, 5)));
    expect(held.scale.toArray()).toEqual(drawn.half.map((v) => expect.closeTo(v * 2, 5)));
    disposeScene(landed.scene);
    disposeScene(room.scene);
  });

  it("keeps a zone's ceiling light on the ceiling while the zone is raised", () => {
    const zone = { id: "a", name: "Z", entertainmentAreaId: "x", centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.2, scaleY: 0.25, scaleZ: 0.4, channelIndices: [0] };
    const room = buildRoomScene(
      { ...furnished, zones: [zone], hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0, zOrigin: "user", fixture: "ceiling", zoneId: "a", zoneRelativePosition: { x: 0, y: 0, z: 0 } }] },
      OPTIONS,
    );
    room.holdZone("a", { x0: 2, y0: 1.5, x1: 3, y1: 2.5 }, 0.6);
    expect(room.scene.getObjectByName("zone-light")!.position.y).toBeCloseTo(furnished.dimensions.heightMeters - 0.01, 5);
    disposeScene(room.scene);
  });
});

describe("buildRoomScene — a strip held in another shape", () => {
  const strip: UsbStripPlacement = { stripId: "s", startX: 1, startY: 2, endX: 2, endY: 2, ledCount: 60, ledsPerMeter: 60, mountHeightMeters: 0.5 };
  const build = (over: Partial<UsbStripPlacement> = {}) => buildRoomScene({ ...DEFAULT_ROOM_MAP, tvAnchor: undefined, usbStrips: [{ ...strip, ...over }] }, OPTIONS);
  const bent = { ...strip, corners: [{ x: 1.5, y: 2 }], endX: 1.5, endY: 2.4, rises: [0, 0.3] };
  const shown = (scene: Scene) => {
    let n = 0;
    scene.traverseVisible((o) => (n += o instanceof InstancedMesh ? 1 : 0));
    return n;
  };
  const drawn = (scene: Scene) => {
    let n = 0;
    scene.traverse((o) => (n += o instanceof Mesh ? 1 : 0));
    return n;
  };

  it("draws it with its box and its mark, in the strip's own colour, and puts back the one it was built with", () => {
    const room = build();
    room.setPixelsPerMetre(3000);
    room.select("usb-s");
    const own = { ...room.pickables.find((p) => p.id === "usb-s")! };
    const [seen, all] = [shown(room.scene), drawn(room.scene)];
    room.holdStrip("usb-s", bent);
    room.setPixelsPerMetre(3000);
    expect(shown(room.scene)).toBe(seen + 1);
    expect(room.pickables.filter((p) => p.id === "usb-s")).toHaveLength(1);
    expect(room.pickables.find((p) => p.id === "usb-s")!.legs).toHaveLength(2);
    room.holdStrip("usb-s", null);
    expect(room.pickables.find((p) => p.id === "usb-s")).toMatchObject(own);
    expect(room.pickables.find((p) => p.id === "usb-s")!.legs).toBeUndefined();
    expect([shown(room.scene), drawn(room.scene)]).toEqual([seen, all]);
    disposeScene(room.scene);
  });

  it("draws one wound on a pole and off it, its box and its edge with it", () => {
    const wound = { ...strip, endX: 1, wrap: { diameterMeters: 0.1, turns: 2 } };
    const room = build();
    room.select("usb-s");
    const all = drawn(room.scene);
    room.holdStrip("usb-s", wound);
    expect(room.pickables.find((p) => p.id === "usb-s")!.outline?.length).toBeGreaterThan(8);
    // Its mark goes round the pole's foot, clear of it.
    let mark: Box3 | null = null;
    room.scene.updateMatrixWorld(true);
    room.scene.traverseVisible((o) => void (o instanceof Mesh && o.geometry.name === "floorBand" && (mark = new Box3().setFromObject(o))));
    expect(mark!.max.x - mark!.min.x).toBeGreaterThan(0.2);
    room.holdStrip("usb-s", strip);
    expect(room.pickables.find((p) => p.id === "usb-s")!.outline).toBeUndefined();
    room.holdStrip("usb-s", wound);
    room.holdStrip("usb-s", null);
    expect(room.pickables.find((p) => p.id === "usb-s")!.outline).toBeUndefined();
    expect(drawn(room.scene)).toBe(all);
    disposeScene(room.scene);
  });

  it("holds several at once and lets go of each by itself", () => {
    const room = buildRoomScene({ ...DEFAULT_ROOM_MAP, tvAnchor: undefined, usbStrips: [strip, { ...strip, stripId: "t", startY: 3, endY: 3 }] }, OPTIONS);
    const x = (id: string) => Math.round(room.pickables.find((p) => p.id === id)!.centre.x * 100) / 100;
    const [s, t] = [x("usb-s"), x("usb-t")];
    const all = drawn(room.scene);
    room.holdStrip("usb-s", { ...strip, startX: strip.startX + 0.5, endX: strip.endX + 0.5 });
    room.holdStrip("usb-t", { ...strip, stripId: "t", startY: 3, endY: 3, startX: strip.startX + 0.3, endX: strip.endX + 0.3 });
    expect([x("usb-s") - s, x("usb-t") - t]).toEqual([expect.closeTo(0.5), expect.closeTo(0.3)]);
    room.holdStrip("usb-s", null);
    expect([x("usb-s") - s, x("usb-t") - t]).toEqual([expect.closeTo(0), expect.closeTo(0.3)]);
    room.holdStrip("usb-t", null);
    expect([x("usb-t"), drawn(room.scene)]).toEqual([t, all]);
    disposeScene(room.scene);
  });

  it("frees what each step drew, and the strip it was built with goes with the scene", () => {
    const room = build();
    const own: BufferGeometry[] = [];
    room.scene.traverse((o) => void (o instanceof InstancedMesh && own.push(o.geometry)));
    const freed = vi.fn<() => void>();
    for (const geometry of own) geometry.addEventListener("dispose", freed);
    room.holdStrip("usb-s", { ...bent, endY: 2.6 });
    const count = drawn(room.scene);
    const step = vi.fn<() => void>();
    room.scene.traverseVisible((o) => void (o instanceof InstancedMesh && o.geometry.addEventListener("dispose", step)));
    const held = shown(room.scene);
    for (let i = 0; i < 20; i++) room.holdStrip("usb-s", { ...bent, endY: 2.6 + i / 100 });
    expect(drawn(room.scene)).toBe(count);
    expect(step).toHaveBeenCalledTimes(held);
    expect(freed).not.toHaveBeenCalled();
    disposeScene(room.scene);
    expect(freed).toHaveBeenCalledTimes(own.length);
  });

  it("paints one that had no run in the room's colour, with one material for all its steps", () => {
    const room = build({ endX: 1.01 });
    const lit = () => {
      const found = new Set<MeshBasicMaterial>();
      room.scene.traverseVisible((o) => void (o instanceof Mesh && o.material instanceof MeshBasicMaterial && !o.material.toneMapped && o.geometry.type === "BoxGeometry" && !(o instanceof InstancedMesh) && found.add(o.material)));
      return [...found];
    };
    const before = lit();
    room.setMood(0x2040ff, { level: 1, ambient: 1, strip: 1, daylight: 0.5 });
    room.holdStrip("usb-s", strip);
    const [material, ...rest] = lit().filter((m) => !before.includes(m));
    expect(rest).toEqual([]);
    expect(material!.color.getHex()).toBe(0x2040ff);
    const freed = vi.fn<() => void>();
    material!.addEventListener("dispose", freed);
    for (let i = 0; i < 20; i++) room.holdStrip("usb-s", { ...strip, endY: strip.endY + i / 100 });
    expect(lit().filter((m) => !before.includes(m))).toEqual([material]);
    room.setMood(0xff2040, { level: 1, ambient: 1, strip: 1, daylight: 0.5 });
    expect(material!.color.getHex()).toBe(0xff2040);
    expect(freed).not.toHaveBeenCalled();
    room.holdStrip("usb-s", null);
    expect(freed).toHaveBeenCalledTimes(1);
    disposeScene(room.scene);
  });

  it("draws one that had no run to draw, and takes it away again", () => {
    const room = build({ endX: 1.01 });
    expect(room.pickables.some((p) => p.id === "usb-s")).toBe(false);
    room.holdStrip("usb-s", strip);
    expect(room.pickables.some((p) => p.id === "usb-s")).toBe(true);
    room.holdStrip("usb-s", null);
    expect(room.pickables.some((p) => p.id === "usb-s")).toBe(false);
    disposeScene(room.scene);
  });
});

describe("buildRoomScene — the calm room, for the view from straight above", () => {
  const over: RoomMapConfig = {
    ...DEFAULT_ROOM_MAP,
    furniture: [{ id: "table", type: "table", variant: "coffee", x: 2, y: 1.6, width: 1, height: 0.6 }],
    hueChannels: [
      { channelIndex: 0, x: 0, y: 0, z: 1, zOrigin: "user", fixture: "ceiling" },
      { channelIndex: 1, x: -0.8, y: 0, z: -0.4, zOrigin: "user", fixture: "tableLamp" },
    ],
    structures: [
      { id: "l", kind: "light", x: 1, y: 1, fixture: "pendant" },
      { id: "b", kind: "beam", x1: 1, y1: 0, x2: 1, y2: 4, width: 0.2, dropMeters: 0.3 },
    ],
  };
  const lit = (scene: Scene) => {
    const out = { lights: 0, instanced: 0, highest: 0 };
    scene.traverse((o) => {
      if (o instanceof InstancedMesh) out.instanced++;
      if ((o as { isPointLight?: boolean }).isPointLight || (o as { isSpotLight?: boolean }).isSpotLight) out.lights++;
      if (o instanceof Mesh && !(o instanceof InstancedMesh) && (o.material as { vertexColors?: boolean }).vertexColors) out.highest = Math.max(out.highest, new Box3().setFromObject(o).max.y);
    });
    return out;
  };

  it("lets no lamp give light, and leaves out what hangs over the room", () => {
    const full = buildRoomScene(over, OPTIONS);
    const calm = buildRoomScene(over, { ...OPTIONS, calm: true });
    expect(lit(full.scene)).toMatchObject({ lights: expect.any(Number), highest: expect.closeTo(DEFAULT_ROOM_MAP.dimensions.heightMeters, 1) });
    expect(lit(full.scene).lights).toBeGreaterThan(0);
    // The walls are the highest thing left.
    expect(lit(calm.scene)).toEqual({ lights: 0, instanced: 0, highest: expect.closeTo(calm.standing, 2) });
    disposeScene(full.scene);
    disposeScene(calm.scene);
  });

  it("keeps a lamp that stands, and every light to be picked and carried", () => {
    const full = buildRoomScene(over, OPTIONS);
    const calm = buildRoomScene(over, { ...OPTIONS, calm: true });
    expect(calm.pickables.map((p) => p.id)).toEqual(full.pickables.map((p) => p.id));
    const drawn = (room: typeof calm) => room.scene.children.reduce((n, o) => n + (o instanceof Mesh && !(o instanceof InstancedMesh) ? o.geometry.getAttribute("position").count : 0), 0);
    const none = buildRoomScene({ ...over, hueChannels: [] }, { ...OPTIONS, calm: true });
    expect(drawn(calm)).toBeGreaterThan(drawn(none));
    for (const room of [full, calm, none]) disposeScene(room.scene);
  });
});
