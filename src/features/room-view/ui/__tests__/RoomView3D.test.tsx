/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { act, cleanup, render } from "@testing-library/react";
import { useMemo, useState } from "react";
import { Box3, type BoxGeometry, type BufferAttribute, type Camera, InstancedMesh, type Material, Matrix4, Mesh, type MeshBasicMaterial, type Object3D, type OrthographicCamera, Vector3 } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { planMetresToHue } from "@/features/room-map/model/hueChannelPosition";
import { carryGroup } from "@/features/room-map/model/groupMove";
import { landCarried } from "@/features/room-map/model/carryLanding";
import { inLamps } from "@/features/room-map/model/hueLamps";
import { lightHeightMetres } from "@/features/room-map/model/lightSeat";
import { furnitureObjectId, hueChannelObjectId } from "@/features/room-map/model/objectId";
import type { ZoneMarks } from "@/features/room-map/model/zoneMarks";
import type { ZoneRect } from "@/features/room-map/model/zoneRect";
import { DEFAULT_ROOM_MAP, type FloorFinish, type HueZone, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { LedStrip } from "@/shared/contracts/strips";

import { VIEW_THROW_SHARE } from "../scene/beams";
import { __resetLivePaceForTests } from "../../state/livePace";
import { editTools } from "../editTools";
import View, { __closeParkedRoomViewForTests, type CameraCommand, type LiveLights, type MovePiece, parkedViewReady, type RoomDropTarget, type RoomView3DProps } from "../RoomView3D";
import type { LiveLightColours } from "../roomScene";

/** As the editor has it. */
const RoomView3D = (props: Parameters<typeof View>[0]) => <View tools={editTools} {...props} />;

const gl = vi.hoisted(() => ({
  throwOnCreate: false,
  context: undefined as unknown,
  orbits: [] as Array<{ object: { zoom: number }; target: { x: number; y: number; z: number; set: (x: number, y: number, z: number) => void } }>,
  renderers: [] as Array<{
    domElement: HTMLCanvasElement;
    shadowMap: { enabled: boolean };
    render: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    forceContextLoss: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>();
  class FakeRenderer {
    domElement = document.createElement("canvas");
    shadowMap = { enabled: false, type: 0, autoUpdate: true, needsUpdate: false };
    outputColorSpace = "";
    toneMapping = 0;
    render = vi.fn<() => void>();
    dispose = vi.fn<() => void>();
    forceContextLoss = vi.fn<() => void>();
    setPixelRatio = vi.fn<() => void>();
    setClearColor = vi.fn<() => void>();
    setSize = vi.fn<() => void>();
    getContext = vi.fn<() => unknown>(() => gl.context);
    // Resolved by a timer, as a real compile is, so an unmount can land before it.
    /** The programs of the first room; a later one is drawn with the same and waits for none. */
    made = false;
    compileAsync = vi.fn<() => Promise<void>>(async () => {
      if (!this.made) await new Promise<void>((resolve) => setTimeout(resolve, 50));
      this.made = true;
    });
    constructor() {
      if (gl.throwOnCreate) throw new Error("no WebGL context");
      gl.renderers.push(this);
    }
  }
  return { ...actual, WebGLRenderer: FakeRenderer };
});

vi.mock("three/addons/controls/OrbitControls.js", async () => {
  const { Vector3 } = await import("three");
  return {
    OrbitControls: class {
      target = new Vector3();
      constructor(public object: unknown) {
        gl.orbits.push(this as never);
      }
      update = () => false;
      addEventListener = vi.fn<() => void>();
      maxZoom = 8;
      minZoom = 0.6;
      dispose = vi.fn<() => void>();
    },
  };
});

const builds = vi.hoisted(() => ({
  count: 0,
  last: null as unknown,
  scene: null as Object3D | null,
  moods: [] as Array<readonly number[] | undefined>,
  throwNext: false,
  live: [] as Array<{ ids: string[]; share: number; gain: number }>,
}));
vi.mock("../roomScene", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../roomScene")>();
  const asked = (config: unknown) => {
    builds.count++;
    builds.last = config;
    if (!builds.throwNext) return;
    builds.throwNext = false;
    throw new Error("build failed");
  };
  const watched = (built: ReturnType<typeof actual.buildRoomScene>) => {
      builds.scene = built.scene;
      const setMood = built.setMood.bind(built);
      built.setMood = (...mood: Parameters<typeof built.setMood>) => {
        builds.moods.push(mood[2]);
        return setMood(...mood);
      };
      const setLive = built.setLive.bind(built);
      built.setLive = (colours, share, gain) => {
        builds.live.push({ ids: [...(colours?.keys() ?? [])], share, gain });
        return setLive(colours, share, gain);
      };
      return built;
  };
  return {
    ...actual,
    buildRoomScene: (...args: Parameters<typeof actual.buildRoomScene>) => {
      asked(args[0]);
      return watched(actual.buildRoomScene(...args));
    },
    roomSteps: function* (...args: Parameters<typeof actual.roomSteps>) {
      asked(args[0]);
      return watched(yield* actual.roomSteps(...args));
    },
  };
});

// The glow pass needs a real context; the fake renderer draws the room straight.
vi.mock("../scene/bloom", () => ({
  setRoomCurve: () => {},
  BLOOM_LAYER: 1,
  OVERLAY: "overlay",
  createBloom: (renderer: { render: (...args: unknown[]) => void; compileAsync: (...args: unknown[]) => Promise<void> }) => ({
    render: (scene: unknown, camera: unknown) => renderer.render(scene, camera),
    compile: (scene: unknown, camera: unknown) => renderer.compileAsync(scene, camera),
    setSize: () => {},
    dispose: () => {},
  }),
}));

const looks = vi.hoisted(() => ({ read: 0 }));
vi.mock("../scene/lookRoom", async (importOriginal) => {
  looks.read++;
  return importOriginal<typeof import("../scene/lookRoom")>();
});
const accents = vi.hoisted(() => ({ read: 0 }));
vi.mock("../scene/accents", async (importOriginal) => {
  accents.read++;
  return importOriginal<typeof import("../scene/accents")>();
});

const keys = vi.hoisted(() => ({ mac: false }));
vi.mock("@/features/room-map/ui/keyCaps", () => ({
  get IS_MAC() {
    return keys.mac;
  },
}));

class StubResizeObserver {
  observe() {}
  disconnect() {}
}

/** A room with no size on screen is never drawn. */
const sized = () => vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));

describe("RoomView3D", () => {
  let realResizeObserver: typeof globalThis.ResizeObserver;

  beforeEach(() => {
    vi.useFakeTimers();
    gl.throwOnCreate = false;
    gl.context = undefined;
    gl.renderers = [];
    gl.orbits = [];
    realResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = StubResizeObserver as unknown as typeof globalThis.ResizeObserver;
  });

  afterEach(() => {
    // Unmounted here, before the parked view is closed: the library's own cleanup runs after this.
    cleanup();
    __closeParkedRoomViewForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.ResizeObserver = realResizeObserver;
  });

  // A face or stage switch unmounts the view and mounts another: a new context each time paused.
  it("hands its renderer to the next view opened within the park time, drawn at once", async () => {
    const first = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={() => {}} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    const renderer = gl.renderers[0]!;
    first.unmount();
    expect(renderer.forceContextLoss).not.toHaveBeenCalled();

    const { container, unmount } = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={() => {}} />);
    expect(gl.renderers).toHaveLength(1);
    expect(container.querySelector("canvas")).toBe(renderer.domElement);
    expect(container.querySelector("[data-ready]")).not.toBeNull();
    unmount();
  });

  it("says when its first frame is drawn, and at once when it adopts a drawn view", async () => {
    // A sized host: the view draws nothing into a box with no size.
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
    const onDrawn = vi.fn<() => void>();
    const first = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={() => {}} onDrawn={onDrawn} />);
    expect(onDrawn).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(onDrawn).toHaveBeenCalledTimes(1);
    first.unmount();
    expect(parkedViewReady()).toBe(true);

    const adopted = vi.fn<() => void>();
    const { unmount } = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={() => {}} onDrawn={adopted} />);
    expect(adopted).toHaveBeenCalledTimes(1);
    expect(onDrawn).toHaveBeenCalledTimes(1);
    unmount();
    rect.mockRestore();
  });

  // Picked from above, a floor was laid once more when 3D came back from the park.
  it("plays a change of the floor, but not one that was made while the view was parked", async () => {
    const roomWith = (floor: FloorFinish) => ({ ...DEFAULT_ROOM_MAP, surfaces: { floor } });
    const rect = sized();
    const settle = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    const under = () => builds.scene!.children.filter(({ position }) => position.y < 0 && position.y > -0.03).length;
    const first = render(<RoomView3D config={roomWith("oak")} label="Room" onFail={() => {}} />);
    await settle(400);
    first.rerender(<RoomView3D config={roomWith("checker")} label="Room" onFail={() => {}} />);
    await settle(150);
    expect(under()).toBe(1);
    await settle(2000);
    expect(under()).toBe(0);
    first.unmount();

    const back = render(<RoomView3D config={roomWith("walnut")} label="Room" onFail={() => {}} />);
    await settle(150);
    expect((builds.last as { surfaces: unknown }).surfaces).toEqual({ floor: "walnut" });
    expect(under()).toBe(0);
    await settle(1000);
    back.rerender(<RoomView3D config={roomWith("ash")} label="Room" onFail={() => {}} />);
    await settle(150);
    expect(under()).toBe(1);
    back.unmount();
    rect.mockRestore();
  });

  // An open room that nothing moves in costs the graphics card nothing.
  it("draws nothing over ten still minutes, its owner's renders included", async () => {
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
    const onFail = vi.fn<(error: unknown) => void>();
    const { rerender, unmount } = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={onFail} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    const draw = gl.renderers[0]!.render;
    expect(draw).toHaveBeenCalled();
    draw.mockClear();
    const timers = vi.getTimerCount();
    // Told at once: ten minutes of a view that never rests would take as long to fail.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(draw).not.toHaveBeenCalled();

    for (let minute = 0; minute < 10; minute++) {
      rerender(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={onFail} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
    }

    expect(draw).not.toHaveBeenCalled();
    expect(timers).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    unmount();
    rect.mockRestore();
  });

  it("closes a parked view once the park time passes", async () => {
    const { unmount } = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={() => {}} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    const renderer = gl.renderers[0]!;
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
    expect(renderer.forceContextLoss).toHaveBeenCalledTimes(1);
  });

  it("hands the context back and never draws when closed before its programs compile", async () => {
    const { unmount } = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={() => {}} />);
    const renderer = gl.renderers[0];

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(renderer?.render).not.toHaveBeenCalled();
    expect(renderer?.dispose).toHaveBeenCalledTimes(1);
    expect(renderer?.forceContextLoss).toHaveBeenCalledTimes(1);
  });

  // Built in one go, a large room held the whole page: a press on another one waited for it.
  it("builds a room in slices, and lets go of it when the page is left meanwhile", async () => {
    // Between two slices the page's turn comes by this test's clock.
    vi.stubGlobal("scheduler", { postTask: async (run: () => void) => void setTimeout(run) });
    const clock = performance.now.bind(performance);
    let late = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock() + (late += 5));
    builds.scene = null;
    const onFail = vi.fn<(error: unknown) => void>();
    const { unmount } = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={onFail} />);
    expect(builds.scene).toBeNull();
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(builds.scene).toBeNull();
    expect(gl.renderers[0]!.forceContextLoss).toHaveBeenCalledOnce();

    const again = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={onFail} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(builds.scene).not.toBeNull();
    expect(onFail).not.toHaveBeenCalled();
    again.unmount();
    vi.unstubAllGlobals();
  });

  it("keeps its renderer when the room map changes", () => {
    const onFail = vi.fn<(error: unknown) => void>();
    const { rerender, unmount } = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={onFail} />);
    rerender(<RoomView3D config={{ ...DEFAULT_ROOM_MAP, furniture: [] }} label="Room" onFail={onFail} />);

    expect(gl.renderers).toHaveLength(1);
    expect(gl.renderers[0]?.forceContextLoss).not.toHaveBeenCalled();
    unmount();
  });

  // Carrying a piece rebuilt the scene and put the orbit back on the room's middle.
  it("keeps where the view looks when the room's contents change, not its size", () => {
    const onFail = vi.fn<(error: unknown) => void>();
    const { rerender, unmount } = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={onFail} />);
    const orbit = gl.orbits[0]!;
    orbit.target.set(1.5, 0.2, -0.8);
    rerender(<RoomView3D config={{ ...DEFAULT_ROOM_MAP, furniture: [] }} label="Room" onFail={onFail} />);
    expect([orbit.target.x, orbit.target.y, orbit.target.z]).toEqual([1.5, 0.2, -0.8]);
    unmount();
  });

  describe("an inspector edit", () => {
    const sofa = { id: "sofa", type: "sofa" as const, x: 1, y: 2, width: 2, height: 0.9 };
    const room = (x: number): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, furniture: [{ ...sofa, x }] });
    /** With another piece in its place, which nothing on show can be stepped into. */
    const other = (x: number): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, furniture: [{ ...sofa, type: "bed", x }] });
    const families = new Map();
    const rest = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
    const open = async (props: Partial<Parameters<typeof RoomView3D>[0]> = {}) => {
      const view = (config: ReturnType<typeof room>, more: Partial<Parameters<typeof RoomView3D>[0]> = {}) => (
        <RoomView3D config={config} lampFamilies={families} label="Room" onFail={() => {}} {...props} {...more} />
      );
      const rendered = render(view(room(1)));
      await rest();
      builds.count = 0;
      return { ...rendered, view };
    };

    // Every step of the inspector's X built the whole room again: ~90 ms a step in a furnished one.
    it("slides a piece in place and builds the latest room once the steps rest", async () => {
      const { rerender, unmount, view } = await open();
      for (let i = 1; i <= 8; i++) rerender(view(room(1 + i * 0.05)));
      expect(builds.count).toBe(0);
      await rest();
      expect(builds.count).toBe(1);
      expect((builds.last as ReturnType<typeof room>).furniture[0]!.x).toBeCloseTo(1.4);
      await rest();
      rerender(view(other(1.4)));
      expect(builds.count).toBe(2);
      unmount();
    });

    // Every degree built the room again, five times a second at the best: the piece jumped after the field.
    it("turns and stretches a piece in place as it slides one, its mark with it, for as long as the hand is down", async () => {
      const { rerender, unmount, view } = await open();
      const as = (patch: object): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, furniture: [{ ...sofa, ...patch }] });
      const mark = () => builds.scene!.getObjectByName("selection")!;
      rerender(view(room(1), { selectedId: furnitureObjectId("sofa") }));
      window.dispatchEvent(new Event("pointerdown"));
      for (let rotation = 1; rotation <= 30; rotation++) rerender(view(as({ rotation }), { selectedId: furnitureObjectId("sofa") }));
      expect(mark().rotation.y).toBeCloseTo(-Math.PI / 6);
      // Resting on the way is not letting go.
      await rest();
      await rest();
      expect(builds.count).toBe(0);
      for (const width of [2.2, 2.6, 3]) rerender(view(as({ width }), { selectedId: furnitureObjectId("sofa") }));
      expect(mark().rotation.y).toBeCloseTo(0);
      expect(builds.count).toBe(0);
      window.dispatchEvent(new Event("pointerup"));
      await rest();
      expect(builds.count).toBe(1);
      expect((builds.last as RoomMapConfig).furniture[0]).toMatchObject({ width: 3 });
      unmount();
    });

    // Held off for as long as the hand was down, a room typed smaller stayed as large as it had been.
    it("builds what it could not step in place as the hand rests, though it is still down", async () => {
      const { rerender, unmount, view } = await open();
      window.dispatchEvent(new PointerEvent("pointerdown"));
      const wide = (widthMeters: number): RoomMapConfig => ({ ...room(1), dimensions: { ...DEFAULT_ROOM_MAP.dimensions, widthMeters } });
      const small = wide(4.7);
      for (const config of [wide(4.9), wide(4.8), small]) rerender(view(config));
      await rest();
      expect((builds.last as RoomMapConfig).dimensions.widthMeters).toBe(4.7);
      // A piece slid is where it was put already, and waits.
      builds.count = 0;
      rerender(view({ ...small, furniture: [{ ...sofa, x: 1.3 }] }));
      await rest();
      expect(builds.count).toBe(0);
      // Let go of where the page never heard it.
      window.dispatchEvent(new PointerEvent("pointermove", { buttons: 0 }));
      await rest();
      expect(builds.count).toBe(1);
      unmount();
    });

    // Each step built the room again: a few pictures a second, and the wall item stood still between them.
    it("draws a window resized step by step in place, and builds the latest room once the steps rest", async () => {
      const pane = { id: "w", kind: "window" as const, x: 0, y: 2, width: 1, sillMeters: 0.9, heightMeters: 0.8 };
      const { rerender, unmount, view } = await open();
      const base = room(1);
      const at = (width: number, over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...base, structures: [{ ...pane, width }], ...over });
      rerender(view(at(1)));
      await rest();
      builds.count = 0;
      const scene = builds.scene!;
      const drawn = scene.children.length;
      for (let i = 1; i <= 8; i++) rerender(view(at(1 + i * 0.05)));
      expect(builds.count).toBe(0);
      expect(scene.children).toHaveLength(drawn + 1);
      await rest();
      expect(builds.count).toBe(1);
      expect((builds.last as RoomMapConfig).structures).toEqual([{ ...pane, width: expect.closeTo(1.4) }]);
      // A piece slid while one is drawn anew is no nudge of the room as it was built.
      await rest();
      rerender(view(at(1.5)));
      rerender(view(at(1.5, { furniture: [{ ...sofa, x: 1.2 }] })));
      expect(builds.count).toBe(2);
      expect(builds.last).toMatchObject({ furniture: [{ x: 1.2 }], structures: [{ width: 1.5 }] });
      unmount();
    });

    it("builds nothing for the same room read again, nor for a template given up before it was on show", async () => {
      const dropRef: { current: RoomDropTarget | null } = { current: null };
      const { rerender, unmount, view } = await open({ dropRef });
      rerender(view({ ...(JSON.parse(JSON.stringify(room(1))) as RoomMapConfig), footprint: undefined }));
      expect(builds.count).toBe(0);
      const scene = builds.scene!;
      expect(dropRef.current!.giveUp()).toBe(false);
      const clock = performance.now.bind(performance);
      let late = 0;
      vi.spyOn(performance, "now").mockImplementation(() => clock() + (late += 5));
      rerender(view({ ...room(1), furniture: [] }, { morphKey: 1 }));
      expect(builds.scene).toBe(scene);
      expect(dropRef.current!.giveUp()).toBe(true);
      rerender(view(room(1), { morphKey: 1 }));
      await rest();
      expect(builds.scene).toBe(scene);
      expect(builds.count).toBe(1);
      unmount();
    });

    // Its middle stays, and that is all the room shows of it to a reader.
    it("builds again for a lamp turned on its spot", async () => {
      const { rerender, unmount, view } = await open();
      const lamp = (along: readonly (readonly [number, number])[]) =>
        inLamps({ ...room(1), hueChannels: along.map(([x, y], i) => ({ channelIndex: i, channelId: i, lightKey: `tube:${i}`, x, y, z: 0, fixture: "tube" as const })) });
      rerender(view(lamp([[0, 0.2], [0, -0.2]])));
      await rest();
      builds.count = 0;
      rerender(view(lamp([[0, 0.2], [0, -0.2]])));
      await rest();
      expect(builds.count).toBe(0);
      rerender(view(lamp([[-0.2, 0], [0.2, 0]])));
      await rest();
      expect(builds.count).toBe(1);
      unmount();
    });

    it("keeps the picture as it is until the programs a changed room needs are made", async () => {
      const rect = sized();
      const { rerender, unmount, view } = await open();
      const renderer = gl.renderers[0]! as (typeof gl.renderers)[number] & { made: boolean };
      renderer.made = false;
      renderer.render.mockClear();
      rerender(view(other(1)));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(40);
      });
      expect(renderer.render).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(40);
      });
      expect(renderer.render).toHaveBeenCalled();
      unmount();
      rect.mockRestore();
    });

    it("frees the room it replaced only once the new one is drawn", async () => {
      const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
      const { rerender, unmount, view } = await open();
      const old = builds.scene!;
      const disposed = vi.fn<() => void>();
      old.traverse((node) => {
        const material = (node as Mesh).material;
        if (material && !Array.isArray(material)) material.addEventListener("dispose", disposed);
      });
      rerender(view(other(1.4)));
      expect(builds.count).toBe(1);
      expect(disposed).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(disposed).toHaveBeenCalled();
      unmount();
      rect.mockRestore();
    });

    it("stretches the screen in place while its size steps, and builds the latest once they rest", async () => {
      const furnished = room(1);
      const tv = (width: number) => ({ ...furnished, tvAnchor: { x: 1.5, y: 0, width, height: 0.08 } });
      const { rerender, unmount, view } = await open();
      rerender(view(tv(1.2)));
      await rest();
      builds.count = 0;
      for (let i = 1; i <= 6; i++) rerender(view(tv(1.2 + i * 0.02)));
      expect(builds.count).toBe(0);
      await rest();
      expect(builds.count).toBe(1);
      expect((builds.last as ReturnType<typeof tv>).tvAnchor.width).toBeCloseTo(1.32);
      unmount();
    });

    it("floats a held library card in the room without building it, and takes it away", async () => {
      const dropRef: { current: RoomDropTarget | null } = { current: null };
      const { unmount } = await open({ dropRef });
      const scene = builds.scene!;
      const before = scene.children.length;
      const piece = { id: "library-drop", type: "chair" as const, x: 1, y: 1, width: 0.5, height: 0.5 };
      for (const x of [1, 1.2, 1.4]) dropRef.current!.preview({ piece: { ...piece, x }, model: { kind: "box" }, valid: x < 1.4 });
      expect(scene.children).toHaveLength(before + 1);
      dropRef.current!.preview({ piece, model: null, valid: true });
      expect(scene.children).toHaveLength(before + 1);
      dropRef.current!.preview(null);
      expect(scene.children).toHaveLength(before);
      expect(builds.count).toBe(0);

      // Let go: it sinks onto the floor, then goes.
      dropRef.current!.preview({ piece, model: { kind: "box" }, valid: true });
      dropRef.current!.settle();
      expect(scene.children).toHaveLength(before + 1);
      await rest();
      expect(scene.children).toHaveLength(before);
      unmount();
      expect(dropRef.current).toBeNull();
    });

    // The held card's outline lay at the floor, under the rug it was carried over.
    it("draws a held card's outline over a rug under it, and at the floor away from one", async () => {
      const dropRef: { current: RoomDropTarget | null } = { current: null };
      const rug = { id: "rug", type: "rug" as const, x: 0.5, y: 0.5, width: 1.4, height: 1.4 };
      const { rerender, unmount, view } = await open({ dropRef });
      rerender(view({ ...room(1), furniture: [{ ...sofa, x: 2.5, y: 3 }, rug] }));
      await rest();
      const scene = builds.scene!;
      const outlineY = (x: number, y: number) => {
        dropRef.current!.preview({ piece: { id: "library-drop", type: "chair", x, y, width: 0.5, height: 0.5 }, model: { kind: "box" }, valid: true });
        let at = Number.NaN;
        scene.children[scene.children.length - 1]!.traverse((o) => {
          if (o instanceof Mesh && o.geometry.name === "floorBand") at = o.position.y;
        });
        return at;
      };
      expect(outlineY(0.95, 0.95)).toBeGreaterThan(0.02);
      expect(outlineY(3, 0.5)).toBeLessThan(0.01);
      dropRef.current!.preview(null);
      unmount();
    });

    it("plays a template out piece by piece in the room it builds at once, and settles into it", async () => {
      const bed = { id: "bed", type: "bed" as const, x: 2, y: 1, width: 1.6, height: 2 };
      const chair = { id: "chair", type: "chair" as const, x: 0.2, y: 0.2, width: 0.5, height: 0.5 };
      const before = { ...room(1), furniture: [{ ...sofa, x: 1 }, bed] };
      const after = { ...room(1), furniture: [{ ...sofa, id: "t-sofa", x: 2.5 }, chair] };
      const { rerender, unmount, view } = await open();
      rerender(view(before));
      await rest();
      builds.count = 0;
      rerender(view(after, { morphKey: 1 }));
      expect(builds.count).toBe(1);
      const scene = builds.scene!;
      // The sofa sliding, the chair rising and the bed going down, each a piece of its own for now.
      const during = scene.children.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });
      expect(scene.children).toHaveLength(during - 3);
      expect(builds.count).toBe(1);

      // An edit after it is an edit again: the one piece slid in place, as an inspector step does.
      rerender(view({ ...after, furniture: [{ ...sofa, id: "t-sofa", x: 2.6 }, chair] }, { morphKey: 1 }));
      expect(scene.children).toHaveLength(during - 2);
      unmount();
    });

    describe("mid-morph", () => {
      const bed = { id: "bed", type: "bed" as const, x: 2, y: 1, width: 1.6, height: 2 };
      const chair = { id: "chair", type: "chair" as const, x: 0.2, y: 0.2, width: 0.5, height: 0.5 };
      const before = { ...room(1), furniture: [{ ...sofa, x: 1 }, bed] };
      const after = { ...room(1), furniture: [{ ...sofa, id: "t-sofa", x: 2.5 }, chair] };
      const morphing = async () => {
        const opened = await open();
        opened.rerender(opened.view(before));
        await rest();
        opened.rerender(opened.view(after, { morphKey: 1 }));
        const during = builds.scene!.children.length;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(100);
        });
        return { ...opened, during };
      };

      it("ends the morph before a nudge lifts a piece it is still gliding", async () => {
        const { rerender, unmount, view, during } = await morphing();
        rerender(view({ ...after, furniture: [{ ...sofa, id: "t-sofa", x: 2.6 }, chair] }, { morphKey: 1 }));
        expect(builds.scene!.children).toHaveLength(during - 2);
        unmount();
      });

      // Applying the previewed template hands the view a copy of the room it is morphing into.
      it("plays on when handed a copy of the room it is morphing into", async () => {
        const { rerender, unmount, view, during } = await morphing();
        builds.count = 0;
        rerender(view({ ...after }, { morphKey: 2 }));
        expect(builds.count).toBe(0);
        expect(builds.scene!.children).toHaveLength(during);
        unmount();
      });

      it("settles the morph before building again, so nothing of it plays on in the new room", async () => {
        const { rerender, unmount, view, during } = await morphing();
        rerender(view(after, { morphKey: 1, lampFamilies: new Map() }));
        const scene = builds.scene!;
        expect(scene.children).toHaveLength(during - 3);
        const draws = gl.renderers[0]!.render.mock.calls.length;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1500);
        });
        expect(scene.children).toHaveLength(during - 3);
        // A morph left running would keep posing the old room's pieces, a frame each.
        expect(gl.renderers[0]!.render.mock.calls.length - draws).toBeLessThanOrEqual(2);
        unmount();
      });
    });

    it("lets a slid piece leave a template by sinking, not vanishing", async () => {
      const bed = { id: "bed", type: "bed" as const, x: 2, y: 1, width: 1.6, height: 2 };
      const kept = { ...sofa, x: 1 };
      const { rerender, unmount, view } = await open();
      rerender(view({ ...room(1), furniture: [kept, bed] }));
      await rest();
      rerender(view({ ...room(1), furniture: [kept, { ...bed, x: 2.1 }] }));
      expect(builds.count).toBe(1);
      rerender(view({ ...room(1), furniture: [kept] }, { morphKey: 1 }));
      // A lifted piece is a pivot, a stretch and an inner group around its copies.
      const lifted = builds.scene!.children.filter((child) => child.type === "Group" && child.children[0]?.children[0]?.type === "Group");
      const drawn = (group: (typeof lifted)[number]) => {
        let points = false;
        group.traverse((node) => {
          const geometry = (node as Mesh).isMesh ? (node as Mesh).geometry : null;
          if (geometry && Array.from(geometry.getAttribute("position").array).some((v) => v !== 0)) points = true;
        });
        return points;
      };
      expect(lifted.length).toBeGreaterThan(0);
      expect(lifted.every(drawn)).toBe(true);
      unmount();
    });

    it("waits for the rest with any edit under 200 ms after a build, and builds new fixtures at once", async () => {
      const { rerender, unmount, view } = await open();
      rerender(view(other(1)));
      expect(builds.count).toBe(1);
      rerender(view(room(1)));
      expect(builds.count).toBe(1);
      await rest();
      expect(builds.count).toBe(2);
      rerender(view(room(1.2)));
      rerender(view(room(1.2), { lampFamilies: new Map([[0, "bulb" as const]]) }));
      expect(builds.count).toBe(3);
      unmount();
    });

    it("builds a waiting room at once when the room is pressed, so a carry lifts from it", async () => {
      const { container, rerender, unmount, view } = await open({ onMovePiece: () => true });
      rerender(view(room(1.3)));
      expect(builds.count).toBe(0);
      container.querySelector("canvas")!.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 5, clientY: 5, bubbles: true }));
      expect(builds.count).toBe(1);
      unmount();
    });

    it("reports a waiting build that fails, as an immediate one is", async () => {
      const onFail = vi.fn<(error: unknown) => void>();
      const { rerender, unmount, view } = await open({ onFail });
      rerender(view(room(1.3)));
      builds.throwNext = true;
      await rest();
      expect(onFail).toHaveBeenCalledWith(expect.objectContaining({ message: "build failed" }));
      unmount();
    });

    it("builds nothing once closed with a build waiting", async () => {
      const { rerender, unmount, view } = await open();
      rerender(view(room(1.3)));
      unmount();
      __closeParkedRoomViewForTests();
      await rest();
      expect(builds.count).toBe(0);
    });
  });

  // Edit's tools are in the editor's chunk: View has none, and draws a room that changed under it anew.
  it("follows a room it is not given the tools to edit", async () => {
    const strip = { stripId: "s", startX: 1, startY: 3, endX: 3, endY: 3, ledCount: 60, mountHeightMeters: 0.5 };
    const moved: RoomMapConfig = { ...DEFAULT_ROOM_MAP, usbStrips: [{ ...strip, startY: 2, endY: 2 }] };
    const { rerender, unmount } = render(<View config={{ ...DEFAULT_ROOM_MAP, usbStrips: [strip] }} label="Room" onFail={() => {}} />);
    await act(() => vi.advanceTimersByTimeAsync(400));
    rerender(<View config={moved} label="Room" onFail={() => {}} />);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(builds.last).toBe(moved);
    unmount();
  });

  describe("the models few rooms have", () => {
    const tv = { x: 1, y: 0.05, width: 1.2, height: 0.08 };
    const plain: RoomMapConfig = { ...DEFAULT_ROOM_MAP, tvAnchor: tv };
    const framed: RoomMapConfig = { ...DEFAULT_ROOM_MAP, tvAnchor: { ...tv, screenStyle: "frame" } };
    const settle = () =>
      act(async () => {
        await vi.dynamicImportSettled();
        await vi.advanceTimersByTimeAsync(400);
      });

    // First in the file to ask for them, or a module already read would hide a stray `import()`.
    it("are never read for a room without one", async () => {
      const { rerender } = render(<RoomView3D config={plain} label="Room" onFail={() => {}} />);
      await settle();
      rerender(<RoomView3D config={{ ...plain, tvAnchor: { ...tv, width: 1.4 } }} label="Room" onFail={() => {}} />);
      await settle();
      expect(accents.read).toBe(0);
    });

    it("are read before a room with one is first built, and the old room stays up while an edit waits for them", async () => {
      builds.count = 0;
      const { unmount } = render(<RoomView3D config={framed} label="Room" onFail={() => {}} />);
      expect(builds.count).toBe(0);
      await settle();
      expect(accents.read).toBe(1);
      expect(builds.count).toBe(1);
      expect(builds.last).toBe(framed);
      unmount();
      __closeParkedRoomViewForTests();

      builds.count = 0;
      const second = render(<RoomView3D config={plain} label="Room" onFail={() => {}} />);
      await settle();
      expect(builds.count).toBe(1);
      second.rerender(<RoomView3D config={framed} label="Room" onFail={() => {}} />);
      expect(builds.last).toBe(plain);
      await settle();
      expect(builds.last).toBe(framed);
    });

    it("are read for a lamp that is drawn apart, picked or said by the bridge, before the room is built with it", async () => {
      const lit = { ...plain, hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0 }] };
      const [bulb, panel] = [new Map(), new Map([[0, "ceilingPanel" as const]])];
      builds.count = 0;
      const { rerender, unmount } = render(<RoomView3D config={lit} lampFamilies={bulb} label="Room" onFail={() => {}} />);
      await settle();
      expect([looks.read, builds.count]).toEqual([0, 1]);
      rerender(<RoomView3D config={lit} lampFamilies={panel} label="Room" onFail={() => {}} />);
      expect(builds.count).toBe(1);
      await settle();
      expect([looks.read, builds.count]).toEqual([1, 2]);
      unmount();
      __closeParkedRoomViewForTests();

      builds.count = 0;
      const picked = { ...lit, hueChannels: [{ ...lit.hueChannels[0]!, fixture: "hexPanels" as const }] };
      render(<RoomView3D config={picked} label="Room" onFail={() => {}} />);
      expect(builds.count).toBe(0);
      await settle();
      expect([builds.count, builds.last]).toEqual([1, picked]);
    });

    // Drawn anew in place it had its new colour at once, and the room built after it nothing to bring it over from.
    it("leave a picture its colour until the room is built that brings the new one in", async () => {
      const frame = { id: "p", kind: "picture" as const, x: 2, y: 0, width: 1, heightMeters: 0.6, bottomMeters: 1.2 };
      const families = new Map();
      const view = (over: { tone?: "white"; width?: number }) => (
        <RoomView3D config={{ ...plain, structures: [{ ...frame, ...over }] }} lampFamilies={families} label="Room" onFail={() => {}} />
      );
      const { rerender, unmount } = render(view({}));
      await settle();
      const scene = builds.scene!;
      const drawn = scene.children.length;
      rerender(view({ tone: "white" }));
      expect(scene.children).toHaveLength(drawn);
      await settle();
      expect(builds.scene).not.toBe(scene);
      rerender(view({ tone: "white", width: 1.1 }));
      expect(builds.scene!.children).toHaveLength(drawn + 1);
      unmount();
    });
  });

  it("draws again when a lost context comes back, and stops listening once closed", async () => {
    const { unmount } = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={() => {}} />);
    const renderer = gl.renderers[0];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    const before = renderer?.render.mock.calls.length ?? 0;

    act(() => {
      renderer?.domElement.dispatchEvent(new Event("webglcontextrestored"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(renderer?.render.mock.calls.length).toBe(before + 1);

    unmount();
    renderer?.domElement.dispatchEvent(new Event("webglcontextrestored"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(renderer?.render.mock.calls.length).toBe(before + 1);
  });

  // The stage stayed empty with nothing said: only a context handed back was ever answered.
  it("gives up on a lost context that does not come back, and not on one that does", async () => {
    sized();
    const onFail = vi.fn<(error: unknown) => void>();
    const onLost = vi.fn<() => void>();
    const onDrawn = vi.fn<() => void>();
    const { container, unmount } = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={onFail} onLost={onLost} onDrawn={onDrawn} />);
    const host = container.firstElementChild!;
    const canvas = gl.renderers[0]!.domElement;
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    await pass(100);
    expect(host).toHaveAttribute("data-ready");

    act(() => void canvas.dispatchEvent(new Event("webglcontextlost")));
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(host).not.toHaveAttribute("data-ready");
    await pass(1000);
    act(() => void canvas.dispatchEvent(new Event("webglcontextrestored")));
    await pass(3000);
    expect(onFail).not.toHaveBeenCalled();
    expect(host).toHaveAttribute("data-ready");
    expect(onDrawn).toHaveBeenCalledTimes(2);

    act(() => void canvas.dispatchEvent(new Event("webglcontextlost")));
    await pass(1600);
    expect(onFail).toHaveBeenCalledWith(expect.objectContaining({ message: "WebGL context lost" }));
    unmount();
  });

  it("opens a new view rather than adopting a parked one whose context went meanwhile", async () => {
    const first = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={() => {}} />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
    first.unmount();
    expect(parkedViewReady()).toBe(true);
    gl.renderers[0]!.domElement.dispatchEvent(new Event("webglcontextlost"));
    expect(parkedViewReady()).toBe(false);
    render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={() => {}} />);
    expect(gl.renderers).toHaveLength(2);
    expect(gl.renderers[0]!.forceContextLoss).toHaveBeenCalled();
  });

  it("draws nothing while the room is still", async () => {
    sized();
    render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={() => {}} />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
    const drawn = gl.renderers[0]!.render.mock.calls.length;
    expect(drawn).toBeGreaterThan(0);
    await act(async () => void (await vi.advanceTimersByTimeAsync(5000)));
    expect(gl.renderers[0]!.render.mock.calls.length).toBe(drawn);
    expect(vi.getTimerCount()).toBe(0);
  });

  describe("on a computer too slow for the full room", () => {
    let frameMs = 16;
    let queue: Array<{ id: number; run: FrameRequestCallback }> = [];
    beforeEach(() => {
      frameMs = 16;
      queue = [];
      let id = 0;
      vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
        queue.push({ id: ++id, run });
        return id;
      });
      vi.stubGlobal("cancelAnimationFrame", (gone: number) => {
        queue = queue.filter((entry) => entry.id !== gone);
      });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      delete document.documentElement.dataset.reducedMotion;
    });

    /** Draws until nothing asks for a frame, each `frameMs` after the last. */
    const drain = (most = 400) => {
      let at = performance.now();
      for (let i = 0; i < most && queue.length > 0; i++) {
        at += frameMs;
        const batch = queue;
        queue = [];
        for (const { run } of batch) run(at);
      }
      expect(queue).toHaveLength(0);
    };
    const move = (frames: number) => {
      const orbit = gl.orbits[gl.orbits.length - 1] as unknown as { update: () => boolean };
      let left = frames;
      orbit.update = () => --left > 0;
      gl.renderers[gl.renderers.length - 1]!.domElement.dispatchEvent(new Event("webglcontextrestored"));
      drain();
    };
    const open = async () => {
      sized();
      const view = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={() => {}} />);
      await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
      drain();
      return view;
    };

    // three damps by the frame: at ten a second a turn let go drifted on, and drew, for ten seconds.
    it("lets a turn run out in the same time at ten frames a second as at sixty", async () => {
      vi.spyOn(console, "info").mockImplementation(() => {});
      await open();
      const orbit = gl.orbits[0] as unknown as { dampingFactor: number };
      const keptAfterASecond = (ms: number) => {
        frameMs = ms;
        move(10);
        return (1 - orbit.dampingFactor) ** (1000 / ms);
      };
      const sixty = keptAfterASecond(1000 / 60);
      expect(keptAfterASecond(100)).toBeCloseTo(sixty, 5);
      expect(sixty).toBeLessThan(0.05);
    });

    it("swaps the full room for a lighter one once the turn ends, with a picture up all along, and once only", async () => {
      vi.spyOn(console, "info").mockImplementation(() => {});
      const { container } = await open();
      const full = gl.renderers[0]!;
      expect(full.shadowMap.enabled).toBe(true);
      frameMs = 100;
      move(60);
      expect(gl.renderers).toHaveLength(2);
      const light = gl.renderers[1]!;
      expect(light.shadowMap.enabled).toBe(false);
      // The new one is still compiling: the full picture stays under it.
      expect(container.contains(full.domElement)).toBe(true);
      expect(full.dispose).not.toHaveBeenCalled();
      await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
      drain();
      expect(light.render).toHaveBeenCalled();
      expect(container.contains(full.domElement)).toBe(false);
      expect(full.dispose).toHaveBeenCalledTimes(1);

      move(60);
      await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
      expect(gl.renderers).toHaveLength(2);
    });

    it("keeps a strip that cannot be lit dark in the lighter room too", async () => {
      vi.spyOn(console, "info").mockImplementation(() => {});
      sized();
      const config = { ...DEFAULT_ROOM_MAP, usbStrips: [{ stripId: "s", startX: 1, startY: 3, endX: 4, endY: 3, ledCount: 90, mountHeightMeters: 0.5 }] };
      render(<RoomView3D config={config} label="Room" onFail={() => {}} unlit={new Set(["usb-s"])} />);
      await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
      drain();
      frameMs = 100;
      move(60);
      expect(gl.renderers).toHaveLength(2);
      const reds: number[] = [];
      builds.scene!.traverse((o) => {
        const { geometry, material } = o as Mesh<BoxGeometry, MeshBasicMaterial>;
        if (geometry?.type === "BoxGeometry" && geometry.parameters.width >= 1 && geometry.parameters.height <= 0.02 && material.toneMapped === false) reds.push(material.color.r);
      });
      expect(reds).toEqual([expect.closeTo(0.02, 1)]);
    });

    // It lay below the first one, off the stage, and the old canvas had stopped answering: for a second a click picked
    // nothing, and a turn was shown and then lost.
    it("answers a click and a turn while the lighter room is still being made ready", async () => {
      vi.spyOn(console, "info").mockImplementation(() => {});
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
      const css = readFileSync(resolve(process.cwd(), "src/features/room-view/ui/RoomView3D.module.css"), "utf8");
      expect(css.match(/\n {2}\.host > canvas \{([^}]*)\}/)?.[1]).toMatch(/position: absolute;\s*inset: 0;/);

      const sofa = { id: "sofa", type: "sofa" as const, x: 0.2, y: 2, width: 1.6, height: 0.8 };
      const config = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 7, depthMeters: 5, heightMeters: 2.5 }, furniture: [sofa] };
      const onPick = vi.fn<(id: string | null) => void>();
      render(<RoomView3D config={config} label="Room" onPick={onPick} onFail={() => {}} />);
      await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
      drain();
      frameMs = 100;
      move(60);
      expect(gl.renderers).toHaveLength(2);
      const light = gl.renderers[1]!;
      expect(light.render).not.toHaveBeenCalled();

      const seen = gl.orbits[0]!.object as unknown as Camera;
      seen.updateMatrixWorld();
      const p = new Vector3(1 - 3.5, 0.2, 2.4 - 2.5).project(seen);
      const at = { clientX: ((p.x + 1) / 2) * 400, clientY: ((1 - p.y) / 2) * 400, button: 0, pointerId: 1, bubbles: true };
      light.domElement.dispatchEvent(new PointerEvent("pointerdown", at));
      light.domElement.dispatchEvent(new PointerEvent("pointerup", at));
      expect(onPick).toHaveBeenCalledWith("furniture-sofa");
    });

    it("keeps the lighter room for every view opened after it", async () => {
      vi.spyOn(console, "info").mockImplementation(() => {});
      const { unmount } = await open();
      frameMs = 100;
      move(60);
      unmount();
      render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={() => {}} />);
      expect(gl.renderers[gl.renderers.length - 1]!.shadowMap.enabled).toBe(false);
    });

    // Nothing is drawn after the last move of a turn without damping, so nobody looked again once the hand let go;
    // and the right button's hold did not count as one, so the room was swapped under it.
    it.each([
      ["a turn, with reduced motion", 0, true],
      ["a turn held still first", 0, false],
      ["a right-drag held still first", 2, false],
    ])("swaps once the hand lets go, not before: %s", async (_, button, reduced) => {
      vi.spyOn(console, "info").mockImplementation(() => {});
      if (reduced) document.documentElement.dataset.reducedMotion = "";
      await open();
      const orbit = gl.orbits[0] as unknown as { addEventListener: { mock: { calls: unknown[][] } } };
      const fire = (type: string) => {
        for (const [name, handler] of orbit.addEventListener.mock.calls) if (name === type) (handler as () => void)();
      };
      const canvas = gl.renderers[0]!.domElement;
      const pointer = (type: string) => canvas.dispatchEvent(new PointerEvent(type, { clientX: 5, clientY: 5, button, pointerId: 1, bubbles: true }));
      frameMs = 100;
      pointer("pointerdown");
      fire("start");
      move(60);
      expect(gl.renderers).toHaveLength(1);
      pointer("pointerup");
      fire("end");
      drain();
      expect(gl.renderers).toHaveLength(2);
    });

    // Swapped mid-drag, the new room knew nothing of what the dock held: its box went until the next move.
    describe("while the dock holds something", () => {
      const zone = { id: "a", name: "Z", entertainmentAreaId: "x", centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.2, scaleY: 0.25, scaleZ: 0.4, channelIndices: [] };
      const channel = { channelIndex: 0, x: 0.5, y: 0.5, z: 0, zOrigin: "user" as const };
      const structures = [{ id: "dining", kind: "light" as const, x: 2, y: 2, fixture: "pendant" as const }];
      const config = { ...DEFAULT_ROOM_MAP, zones: [zone], hueChannels: [channel], structures };
      const hold = async (take: (view: RoomDropTarget) => void) => {
        vi.spyOn(console, "info").mockImplementation(() => {});
        sized();
        const dropRef: { current: RoomDropTarget | null } = { current: null };
        const room = (shown: RoomMapConfig) => <RoomView3D config={shown} label="Room" dropRef={dropRef} onFail={() => {}} />;
        const { rerender } = render(room(config));
        await act(async () => void (await vi.advanceTimersByTimeAsync(300)));
        drain();
        take(dropRef.current!);
        frameMs = 100;
        move(60);
        expect(gl.renderers).toHaveLength(1);
        return { view: dropRef.current!, save: (next: RoomMapConfig) => rerender(room(next)) };
      };

      it.each([
        { what: "a light", take: (v: RoomDropTarget) => v.holdLight(0, { ...channel, z: 0.5 }), drop: (v: RoomDropTarget) => v.holdLight(0, null) },
        { what: "a house light", take: (v: RoomDropTarget) => v.raiseLight("decor-dining", -0.3), drop: (v: RoomDropTarget) => v.raiseLight("decor-dining", null) },
        { what: "a zone", take: (v: RoomDropTarget) => v.holdZone("a", { ...zone, centerX: 0.3 }), drop: (v: RoomDropTarget) => v.holdZone("a", null) },
      ])("waits for $what to be put back", async ({ take, drop }) => {
        const { view } = await hold(take);
        drop(view);
        drain();
        expect(gl.renderers).toHaveLength(2);
      });

      it("waits for the room it is saved in", async () => {
        const { save } = await hold((v) => v.holdLight(0, { ...channel, z: 0.5 }));
        save({ ...config, hueChannels: [{ ...channel, z: 0.5 }] });
        await act(async () => void (await vi.advanceTimersByTimeAsync(300)));
        drain();
        expect(gl.renderers).toHaveLength(2);
      });
    });

    it("keeps the full room where a turn runs at thirty frames a second or better", async () => {
      await open();
      frameMs = 33.4;
      move(120);
      expect(gl.renderers).toHaveLength(1);
    });
  });

  it("turns a step round the room for an arrow key, and says how far round it stands", async () => {
    const dropRef: { current: RoomDropTarget | null } = { current: null };
    const view = (cameraCommand?: CameraCommand) => <RoomView3D config={DEFAULT_ROOM_MAP} label="Room" cameraCommand={cameraCommand} dropRef={dropRef} onFail={() => {}} />;
    const { rerender } = render(view());
    const pass = () => act(async () => void (await vi.advanceTimersByTimeAsync(500)));
    await pass();
    rerender(view({ kind: "reset", seq: 1 }));
    await pass();
    expect(dropRef.current!.azimuth()).toBeCloseTo(Math.PI / 4);
    rerender(view({ kind: "right", seq: 2 }));
    await pass();
    expect(dropRef.current!.azimuth()).toBeCloseTo(Math.PI / 4 + Math.PI / 12);
    rerender(view({ kind: "left", seq: 3 }));
    await pass();
    expect(dropRef.current!.azimuth()).toBeCloseTo(Math.PI / 4);
  });

  // Each repeat took over from a camera part-way along a straight line, nearer the room than where it set out from,
  // until the near plane cut the walls and furniture away.
  it.each(["right", "up", "down"] as const)("stays as far from the room while an arrow is held: %s", async (kind) => {
    const view = (cameraCommand?: CameraCommand) => <RoomView3D config={DEFAULT_ROOM_MAP} label="Room" cameraCommand={cameraCommand} onFail={() => {}} />;
    const { rerender } = render(view());
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    await pass(500);
    rerender(view({ kind: "reset", seq: 1 }));
    await pass(500);
    const { object, target } = gl.orbits[0]! as unknown as { object: { position: Vector3 }; target: Vector3 };
    const away = () => object.position.distanceTo(target);
    const before = away();
    for (let i = 0; i < 60; i++) {
      rerender(view({ kind, seq: 2 + i }));
      await pass(33);
      expect(away()).toBeCloseTo(before, 5);
    }
    rerender(view({ kind: "reset", seq: 99 }));
    await pass(150);
    expect(away()).toBeCloseTo(before, 5);
  });

  it("reports a missing WebGL context instead of throwing out of the effect", () => {
    gl.throwOnCreate = true;
    const onFail = vi.fn<(error: unknown) => void>();

    expect(() => render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onFail={onFail} />)).not.toThrow();
    expect(onFail).toHaveBeenCalledWith(expect.objectContaining({ message: "no WebGL context" }));
  });

  it("frames a picked light and returns to the room when it is let go", async () => {
    const config = { ...DEFAULT_ROOM_MAP, hueChannels: [{ channelIndex: 0, x: 0.8, y: 0.8, z: 0, zOrigin: "bridge" as const }] };
    const onFail = vi.fn<(error: unknown) => void>();
    const { rerender, unmount } = render(<RoomView3D config={config} label="Room" onFail={onFail} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    const target = () => ({ ...gl.orbits[0]!.target });
    const distance = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
      Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    const before = target();

    rerender(<RoomView3D config={config} label="Room" selectedId={hueChannelObjectId(0)} onFail={onFail} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(distance(target(), before)).toBeGreaterThan(0.3);

    rerender(<RoomView3D config={config} label="Room" selectedId={null} onFail={onFail} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(distance(target(), before)).toBeLessThan(1e-3);
    unmount();
  });

  // A lamp then a sofa flew the camera home under a carry about to start; a turn mid-travel was undone every frame.
  it("leaves the camera on a furniture pick, and lets a hand take it mid-travel", async () => {
    const config = {
      ...DEFAULT_ROOM_MAP,
      furniture: [{ id: "sofa", type: "sofa" as const, x: 1, y: 2, width: 2, height: 0.9 }],
      hueChannels: [{ channelIndex: 0, x: 0.8, y: 0.8, z: 0, zOrigin: "bridge" as const }],
    };
    const onFail = vi.fn<(error: unknown) => void>();
    const view = (selectedId: string | null) => <RoomView3D config={config} label="Room" selectedId={selectedId} onFail={onFail} />;
    const settle = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });
    const { rerender, unmount } = render(view(null));
    await settle();
    const orbit = gl.orbits[gl.orbits.length - 1]! as unknown as { object: { zoom: number }; addEventListener: { mock: { calls: unknown[][] } } };
    const fire = (type: string) => {
      for (const [name, handler] of orbit.addEventListener.mock.calls) if (name === type) (handler as () => void)();
    };
    const room = orbit.object.zoom;
    rerender(view(hueChannelObjectId(0)));
    await settle();
    const framed = orbit.object.zoom;
    rerender(view("furniture-sofa"));
    await settle();
    expect(orbit.object.zoom).toBeCloseTo(framed);

    rerender(view(null));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    fire("start");
    const held = orbit.object.zoom;
    await settle();
    fire("end");
    expect(orbit.object.zoom).toBeCloseTo(held);
    expect(held).not.toBeCloseTo(room);
    unmount();
  });

  it("shows a house light held at another height as a box, without building the room, and puts it back", async () => {
    const structures = [{ id: "dining", kind: "light" as const, x: 2, y: 2, fixture: "pendant" as const }];
    const dropRef: { current: RoomDropTarget | null } = { current: null };
    const { unmount } = render(<RoomView3D config={{ ...DEFAULT_ROOM_MAP, structures }} label="Room" dropRef={dropRef} onFail={() => {}} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    const hidden = builds.scene!.getObjectsByProperty("type", "LineSegments").filter((box) => !box.visible);
    const built = builds.count;
    dropRef.current!.raiseLight("decor-dining", 0);
    const box = hidden.find((one) => one.visible)!;
    const from = box.position.y;
    dropRef.current!.raiseLight("decor-dining", -0.5);
    expect(box.position.y).toBeCloseTo(from - 0.5);
    expect(builds.count).toBe(built);
    dropRef.current!.raiseLight("decor-dining", null);
    expect(box.visible).toBe(false);
    unmount();
  });

  describe("what stands beside the selection", () => {
    const config = {
      ...DEFAULT_ROOM_MAP,
      furniture: [
        { id: "sofa", type: "sofa" as const, x: 1, y: 2, width: 2, height: 0.9 },
        { id: "second", type: "other" as const, variant: "monitor" as const, x: 3, y: 1, width: 0.6, height: 0.2 },
      ],
      hueChannels: [{ channelIndex: 0, x: 0.8, y: 0.8, z: 0, zOrigin: "bridge" as const }],
    };
    const settle = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });

    it("goes round to before a light that says which side it is seen from, and back once it is let go", async () => {
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
      sized();
      const facesOf = vi.fn<(objectId: string) => number | null>(() => Math.PI / 2);
      const onProject = vi.fn<NonNullable<React.ComponentProps<typeof RoomView3D>["onProject"]>>();
      const id = hueChannelObjectId(0);
      const view = (selectedId: string | null) => <RoomView3D config={config} label="Room" selectedId={selectedId} facesOf={facesOf} onProject={onProject} onFail={() => {}} />;
      const { rerender } = render(view(null));
      await settle();
      const orbit = gl.orbits[gl.orbits.length - 1]! as unknown as { object: { position: { x: number; z: number }; lookAt: (at: object) => void; updateMatrixWorld: () => void }; target: { x: number; z: number } };
      const round = () => Math.atan2(orbit.object.position.x - orbit.target.x, orbit.object.position.z - orbit.target.z);
      const before = round();
      rerender(view(id));
      await settle();
      expect(facesOf).toHaveBeenLastCalledWith(id);
      expect(Math.abs(round() - Math.PI / 2)).toBeLessThan(0.46);
      expect(Math.abs(round() - before)).toBeGreaterThan(0.1);
      // What is looked at stands in the middle of the view. The controls turn the camera to it, and are a double here.
      orbit.object.lookAt(orbit.target);
      orbit.object.updateMatrixWorld();
      const { target } = gl.orbits[gl.orbits.length - 1]!;
      expect(onProject.mock.lastCall![0](target)).toEqual({ x: expect.closeTo(400, 3), y: expect.closeTo(300, 3) });
      rerender(view(null));
      await settle();
      expect(round()).toBeCloseTo(before, 4);
    });

    it("is told where a light stands with each frame drawn, and nothing while the room is still", async () => {
      const onSpot = vi.fn<NonNullable<React.ComponentProps<typeof RoomView3D>["onSpot"]>>();
      const view = (selectedId: string | null) => <RoomView3D config={config} label="Room" selectedId={selectedId} onSpot={onSpot} onFail={() => {}} />;
      const { rerender, unmount } = render(view(null));
      await settle();
      rerender(view(hueChannelObjectId(0)));
      await settle();
      expect(onSpot.mock.lastCall?.[0]).toMatchObject({ id: hueChannelObjectId(0) });

      const told = onSpot.mock.calls.length;
      const drawn = gl.renderers[0]!.render.mock.calls.length;
      await settle();
      expect(onSpot).toHaveBeenCalledTimes(told);
      expect(gl.renderers[0]!.render).toHaveBeenCalledTimes(drawn);

      rerender(view("furniture-second"));
      await settle();
      expect(onSpot.mock.lastCall?.[0]).toMatchObject({ id: "furniture-second" });

      rerender(view("furniture-sofa"));
      await settle();
      expect(onSpot.mock.lastCall?.[0]).toBeNull();
      unmount();
      expect(onSpot.mock.lastCall?.[0]).toBeNull();
    });
  });

  describe("a piece picked behind the dock", () => {
    // At the corner nearest the camera.
    const config = { ...DEFAULT_ROOM_MAP, furniture: [{ id: "sofa", type: "sofa" as const, x: 2.9, y: 3, width: 2, height: 0.9 }] };
    const view = (selectedId: string | null, bottomInset: number) => (
      <RoomView3D config={config} label="Room" selectedId={selectedId} bottomInset={bottomInset} topInset={48} onFail={() => {}} />
    );
    const settle = (ms = 1500) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    const looking = () => {
      const { target } = gl.orbits[gl.orbits.length - 1]!;
      return [target.x, target.y, target.z];
    };

    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 900, 600));
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900);
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    });
    afterEach(() => {
      vi.restoreAllMocks();
      delete document.documentElement.dataset.reducedMotion;
    });

    /** Zoomed in until the sofa's foot is under a dock 88 px tall. */
    const zoomIn = async () => {
      const { object } = gl.orbits[gl.orbits.length - 1]! as unknown as { object: { zoom: number; updateProjectionMatrix: () => void } };
      object.zoom = 1.8;
      object.updateProjectionMatrix();
      await settle(100);
    };

    it("is slid clear of it, at the same zoom, and the room goes back once it is let go", async () => {
      const { rerender, unmount } = render(view(null, 88));
      await settle();
      await zoomIn();
      const before = looking();
      const zoom = gl.orbits[gl.orbits.length - 1]!.object.zoom;
      rerender(view("furniture-sofa", 88));
      await settle();
      expect(looking()[1]).toBeLessThan(before[1]!);
      expect(gl.orbits[gl.orbits.length - 1]!.object.zoom).toBe(zoom);
      rerender(view(null, 88));
      await settle();
      expect(looking()[1]).toBeCloseTo(before[1]!, 5);
      unmount();
    });

    it("moves nothing for one that is in the clear", async () => {
      const { rerender, unmount } = render(view(null, 88));
      await settle();
      const before = looking();
      rerender(view("furniture-sofa", 88));
      await settle();
      expect(looking()).toEqual(before);
      unmount();
    });

    it("is there at once under reduced motion", async () => {
      document.documentElement.dataset.reducedMotion = "";
      const { rerender, unmount } = render(view(null, 88));
      await settle();
      await zoomIn();
      const before = looking();
      rerender(view("furniture-sofa", 88));
      expect(looking()[1]).toBeLessThan(before[1]!);
      unmount();
    });
  });

  describe("beside a list of its lights", () => {
    const config = { ...DEFAULT_ROOM_MAP, hueChannels: [{ channelIndex: 0, x: -0.5, y: 0, z: 0 }, { channelIndex: 1, x: 0.5, y: 0, z: 0 }] };
    const view = (over: Partial<RoomView3DProps>) => <RoomView3D config={config} label="Room" bottomInset={88} topInset={48} onFail={() => {}} {...over} />;
    const settle = (ms = 1500) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    const WIDTH = 900;
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, WIDTH, 600));
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(WIDTH);
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    });
    afterEach(() => vi.restoreAllMocks());
    const orbit = () => gl.orbits[gl.orbits.length - 1]! as unknown as { target: Vector3; object: OrthographicCamera };
    /** Where what the room turns about is on the canvas, from the left. */
    const middle = () => ((orbit().target.clone().project(orbit().object).x + 1) / 2) * WIDTH;

    it("moves into the part the list leaves free, a step at a time, and back once it is closed", async () => {
      const { rerender, unmount } = render(view({}));
      await settle();
      expect(middle()).toBeCloseTo(450, 0);
      const wide = orbit().object.right;
      rerender(view({ leftInset: 300 }));
      await settle(80);
      expect(middle()).toBeGreaterThan(460);
      expect(middle()).toBeLessThan(595);
      await settle();
      expect(middle()).toBeCloseTo(600, 0);
      expect(orbit().object.right).toBe(wide);
      // Drawn smaller where the free part is narrower than the room is wide.
      rerender(view({ leftInset: 500 }));
      await settle();
      expect(orbit().object.right).toBeGreaterThan(wide);
      rerender(view({}));
      await settle();
      expect([middle(), orbit().object.right]).toEqual([expect.closeTo(450, 0), wide]);
      unmount();
    });

    it("frames a template beside its drawer at once, further over than a list may push the room", async () => {
      const { rerender, unmount } = render(view({}));
      await settle();
      rerender(view({ leftInset: 600 }));
      await settle();
      expect(middle()).toBeCloseTo(720, 0);
      rerender(view({}));
      await settle(80);
      // The list is still on its way out as a template is tried.
      rerender(view({ previewing: true, leftInset: 600 }));
      expect(orbit().object.view?.offsetX).toBe(-300);
      await settle();
      expect(middle()).toBeCloseTo(750, 0);
      rerender(view({}));
      expect(orbit().object.view?.offsetX ?? 0).toBeCloseTo(0);
      await settle();
      expect(middle()).toBeCloseTo(450, 0);
      unmount();
    });

    it("travels to the one of a group that is picked alone, though it was selected before", async () => {
      const both = new Map([["hue-0", false], ["hue-1", false]]);
      const { rerender, unmount } = render(view({}));
      await settle();
      const zoom = orbit().object.zoom;
      rerender(view({ group: both, selectedId: "hue-1" }));
      await settle();
      expect(orbit().object.zoom).toBe(zoom);
      rerender(view({ group: null, selectedId: "hue-1" }));
      await settle();
      expect(orbit().object.zoom).toBeGreaterThan(zoom);
      rerender(view({ group: null, selectedId: null }));
      await settle();
      expect(orbit().object.zoom).toBeCloseTo(zoom, 5);
      unmount();
    });
  });

  describe("the strip behind the screen", () => {
    const config = {
      ...DEFAULT_ROOM_MAP,
      tvAnchor: { x: 1.5, y: 0, width: 1.4, height: 0.1 },
      usbStrips: [{ stripId: "s", portName: "COM3", startX: 1.5, startY: 0.05, endX: 2.9, endY: 0.05, ledCount: 12 }],
    };
    const layout = { counts: { top: 4, right: 2, bottom: 4, left: 2 }, bottomMissing: 0, cornerOwnership: "horizontal" as const, visualPreset: "subtle" as const, startAnchor: "top-start" as const, direction: "cw" as const, totalLeds: 12 };
    const saved = (): LedStrip[] => [{ id: "a", enabled: true, transport: { kind: "serial", portName: "COM3" }, hardware: {}, layout }];
    const view = (selectedId: string | null, strips: readonly LedStrip[]) => <RoomView3D config={config} strips={strips} label="Room" selectedId={selectedId} onFail={() => {}} />;
    const pass = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    /** How far the strip shows through the screen; null while it does not. */
    const through = () => {
      let share: number | null = null;
      builds.scene!.traverseVisible((o) => {
        if (o instanceof InstancedMesh && o.userData.overlay) share = (o.material as Material).opacity;
        else if (o instanceof Mesh && o.userData.overlay && (o.material as Material).customProgramCacheKey().startsWith("lm-led")) share = (o.material as Material).opacity;
      });
      return share;
    };
    beforeEach(() => void sized());
    afterEach(() => void delete document.documentElement.dataset.reducedMotion);

    it("comes through the screen in a moment once it is selected, and then draws nothing more", async () => {
      const strips = saved();
      const { rerender, unmount } = render(view(null, strips));
      await pass(1500);
      expect(through()).toBeNull();
      rerender(view("usb-s", strips));
      expect(through()).toBe(0);
      await pass(60);
      expect(through()).toBeGreaterThan(0);
      expect(through()).toBeLessThan(1);
      await pass(1500);
      expect(through()).toBe(1);
      const { render: draw } = gl.renderers[gl.renderers.length - 1]!;
      const drawn = draw.mock.calls.length;
      await pass(3000);
      expect(draw.mock.calls.length).toBe(drawn);
      rerender(view(null, strips));
      expect(through()).toBeNull();
      unmount();
    });

    it("comes through while it is pointed at in the list, and stays as it is as it is picked", async () => {
      const strips = saved();
      const pointed = (selectedId: string | null, hintedId: string | null) => <RoomView3D config={config} strips={strips} label="Room" selectedId={selectedId} hintedId={hintedId} onFail={() => {}} />;
      const { rerender, unmount } = render(pointed(null, "usb-s"));
      await pass(1500);
      expect(through()).toBe(1);
      rerender(pointed("usb-s", "usb-s"));
      expect(through()).toBe(1);
      rerender(pointed("usb-s", null));
      expect(through()).toBe(1);
      rerender(pointed(null, null));
      expect(through()).toBeNull();
      unmount();
    });

    // Adopted, the view is told its selection twice, and the second ended the fade before its first step.
    it("comes through a room kept from before too, picked while another face was on", async () => {
      const strips = saved();
      const first = render(view(null, strips));
      await pass(1500);
      const count = builds.count;
      first.unmount();
      const { unmount } = render(view("usb-s", strips));
      await pass(500);
      expect(builds.count).toBe(count);
      expect(through()).toBe(1);
      unmount();
    });

    it("is there at once under reduced motion", async () => {
      document.documentElement.dataset.reducedMotion = "";
      const strips = saved();
      const { rerender, unmount } = render(view(null, strips));
      await pass(1500);
      rerender(view("usb-s", strips));
      expect(through()).toBe(1);
      unmount();
    });

    it("is built again when LED Setup saves another layout, and not for the same strips", async () => {
      const strips = saved();
      const { rerender, unmount } = render(view(null, strips));
      await pass(1500);
      const count = builds.count;
      rerender(view(null, strips));
      await pass(500);
      expect(builds.count).toBe(count);
      rerender(view(null, saved()));
      await pass(500);
      expect(builds.count).toBe(count + 1);
      unmount();
    });
  });

  it("frames the next light from the room's view after a click, and forgets it only when the room is turned", async () => {
    const config = {
      ...DEFAULT_ROOM_MAP,
      hueChannels: [
        { channelIndex: 0, x: 0.8, y: 0.8, z: 0, zOrigin: "bridge" as const },
        { channelIndex: 1, x: -0.8, y: 0.8, z: 0, zOrigin: "bridge" as const },
      ],
    };
    const onFail = vi.fn<(error: unknown) => void>();
    const view = (selectedId: string | null) => <RoomView3D config={config} label="Room" selectedId={selectedId} onFail={onFail} />;
    const settle = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });
    const { rerender, unmount } = render(view(null));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    const orbit = gl.orbits[0]! as unknown as { object: { zoom: number }; addEventListener: { mock: { calls: unknown[][] } } };
    const fire = (type: string) => {
      for (const [name, handler] of orbit.addEventListener.mock.calls) if (name === type) (handler as () => void)();
    };
    const room = orbit.object.zoom;
    rerender(view(hueChannelObjectId(0)));
    await settle();
    const framed = orbit.object.zoom;
    expect(framed).toBeGreaterThan(room);

    fire("start");
    fire("end");
    rerender(view(hueChannelObjectId(1)));
    await settle();
    expect(orbit.object.zoom).toBeCloseTo(framed);

    fire("start");
    fire("change");
    fire("end");
    rerender(view(null));
    await settle();
    expect(orbit.object.zoom).toBeCloseTo(framed);
    unmount();
  });

  // Solid to an effect: the lamps took the effect's colours at once while the light eased in.
  it("eases each lamp's colour into an effect's palette", async () => {
    const onFail = vi.fn<(error: unknown) => void>();
    const solid = { level: 1, ambient: 1, strip: 1, daylight: 0.3, brightness: 1, lamp: 0xff0000, sky: { top: 0, mid: 0 } };
    const effect = { ...solid, lamp: 0x008080, palette: [0x00ff00, 0x0000ff] };
    const view = (mood: typeof solid) => <RoomView3D config={DEFAULT_ROOM_MAP} label="Room" mood={mood} onFail={onFail} />;
    const { rerender, unmount } = render(view(solid));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    builds.moods.length = 0;
    rerender(view(effect));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });
    const midway = builds.moods[builds.moods.length - 1];
    expect(midway).toHaveLength(2);
    expect(midway![0]).not.toBe(0x00ff00);
    expect(midway![0]).not.toBe(0xff0000);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(builds.moods[builds.moods.length - 1]).toEqual([0x00ff00, 0x0000ff]);
    unmount();
  });

  // Plan and back to 3D zoomed in once more each time: the standing command ran again on the mount.
  it("does not replay a zoom pressed before the view came back", async () => {
    const onFail = vi.fn<(error: unknown) => void>();
    const command = { kind: "in" as const, seq: 1 };
    const view = (cameraCommand?: typeof command) => (
      <RoomView3D config={DEFAULT_ROOM_MAP} label="Room" selectedId={null} cameraCommand={cameraCommand} onFail={onFail} />
    );
    const settle = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });
    const first = render(view());
    await settle();
    first.rerender(view(command));
    await settle();
    const camera = gl.orbits[gl.orbits.length - 1]!.object;
    const zoomed = camera.zoom;
    first.unmount();
    const again = render(view(command));
    await settle();
    expect(gl.orbits[gl.orbits.length - 1]!.object.zoom).toBeCloseTo(zoomed);
    again.unmount();
  });

  // A template looked at while a light was picked: dropping the pick took the camera back to the old room's view.
  describe("a template tried in the room's place", () => {
    const room = DEFAULT_ROOM_MAP;
    const wide = (widthMeters: number): RoomMapConfig => ({ ...room, dimensions: { ...room.dimensions, widthMeters } });
    const { widthMeters } = room.dimensions;
    const view = (config: RoomMapConfig, previewing: boolean, morphKey: number, cameraCommand?: CameraCommand) => (
      <RoomView3D config={config} label="Room" previewing={previewing} morphKey={morphKey} cameraCommand={cameraCommand} onFail={vi.fn<(error: unknown) => void>()} />
    );
    const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(1500)));
    const seen = () => {
      const { object: camera, target } = gl.orbits[0] as unknown as { object: { zoom: number; position: Vector3 }; target: Vector3 };
      return [camera.zoom, ...camera.position.clone().sub(target).normalize().toArray(), ...target.toArray()].map((part) => Number(part.toFixed(4)));
    };

    it.each([
      ["a smaller one", wide(widthMeters - 1)],
      ["a larger one", wide(widthMeters + 2)],
      ["one of its own size", { ...wide(widthMeters), furniture: [{ id: "s", type: "sofa" as const, x: 1, y: 1, width: 2, height: 1 }] }],
      ["the very room", { ...room }],
    ])("is seen whole, %s too, however close the room was looked at, which comes back as it was", async (_, template) => {
      const { rerender, unmount } = render(view(room, false, 0));
      // The session holds how a room was looked at last.
      rerender(view(room, false, 0, { kind: "reset", seq: 0 }));
      await settle();
      const opened = seen();
      rerender(view(room, false, 0, { kind: "in", seq: 1 }));
      await settle();
      const close = seen();
      expect(close[0]).toBeGreaterThan(opened[0]!);

      rerender(view(template, true, 1, { kind: "in", seq: 1 }));
      await settle();
      expect(seen().slice(0, 4)).toEqual(opened.slice(0, 4));
      rerender(view(room, false, 2, { kind: "in", seq: 1 }));
      await settle();
      expect(seen()).toEqual(close);

      // Whole again after a reset between the two: what was left there was closer.
      rerender(view(room, false, 2, { kind: "reset", seq: 2 }));
      await settle();
      rerender(view(template, true, 3, { kind: "reset", seq: 2 }));
      await settle();
      expect(seen().slice(0, 4)).toEqual(opened.slice(0, 4));
      unmount();
    });

    it("is fitted beside a drawer over the view's left", async () => {
      sized();
      const { rerender, unmount } = render(<RoomView3D config={room} label="Room" onFail={vi.fn<(error: unknown) => void>()} />);
      await settle();
      const camera = gl.orbits[0]!.object as unknown as OrthographicCamera;
      const whole = camera.right;
      rerender(<RoomView3D config={{ ...room, furniture: [] }} label="Room" previewing leftInset={500} onFail={vi.fn<(error: unknown) => void>()} />);
      await settle();
      // In the 300 px that are left of 800, from the middle of the view to the middle of those.
      expect(camera.view).toMatchObject({ enabled: true, offsetX: -250 });
      expect(camera.right).toBeGreaterThan(whole * 1.5);
      unmount();
    });

    it("is still seen whole once it is picked", async () => {
      const { rerender, unmount } = render(view(room, false, 0));
      rerender(view(room, false, 0, { kind: "in", seq: 1 }));
      await settle();
      const template = wide(widthMeters + 2);
      rerender(view(template, true, 1, { kind: "in", seq: 1 }));
      await settle();
      rerender(view({ ...template }, false, 2, { kind: "in", seq: 1 }));
      await settle();
      expect(seen()[0]).toBe(1);
      unmount();
    });
  });

  it("keeps a template's camera when its preview drops the pick, and frames the light once on the way back", async () => {
    const config = { ...DEFAULT_ROOM_MAP, hueChannels: [{ channelIndex: 0, x: 0.8, y: 0.8, z: 0, zOrigin: "bridge" as const }] };
    const template = { ...DEFAULT_ROOM_MAP, dimensions: { ...DEFAULT_ROOM_MAP.dimensions, widthMeters: DEFAULT_ROOM_MAP.dimensions.widthMeters + 2 } };
    const onFail = vi.fn<(error: unknown) => void>();
    const view = (room: RoomMapConfig, selectedId: string | null, morphKey: number) => (
      <RoomView3D config={room} label="Room" selectedId={selectedId} morphKey={morphKey} onFail={onFail} />
    );
    const settle = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });
    const { rerender, unmount } = render(view(config, null, 0));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    const camera = gl.orbits[0]!.object;
    rerender(view(config, hueChannelObjectId(0), 0));
    await settle();
    const framed = camera.zoom;

    rerender(view(template, null, 1));
    const shown = camera.zoom;
    await settle();
    expect(camera.zoom).toBeCloseTo(shown);

    rerender(view(config, hueChannelObjectId(0), 2));
    await settle();
    expect(camera.zoom).toBeCloseTo(framed);
    unmount();
  });

  describe("the strips' own colours", () => {
    const strip = { stripId: "s", startX: 1, startY: 3, endX: 4, endY: 3, ledCount: 60 };
    const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, tvAnchor: undefined, usbStrips: [strip] };
    const lit = { level: 0.2, ambient: 1, strip: 1, daylight: 0.3, brightness: 1, lamp: 0xa99bff, sky: { top: 0, mid: 0 } };
    const off = { ...lit, level: 0, strip: 0, brightness: 0 };
    let send: ((colours: LiveLightColours | null) => void) | null = null;
    const live: LiveLights = {
      listen(draw) {
        send = draw;
        return () => {
          send = null;
        };
      },
    };
    const of = (level: number): LiveLightColours => new Map([["usb-s", new Uint8Array(180).fill(level)]]);
    const view = (mood = lit) => <RoomView3D config={config} label="Room" mood={mood} live={live} onFail={() => {}} />;
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    const drawn = () => gl.renderers[0]!.render.mock.calls.length;
    const last = () => builds.live[builds.live.length - 1];
    const open = async () => {
      sized();
      const rendered = render(view());
      await pass(1500);
      builds.live = [];
      return rendered;
    };

    beforeEach(() => {
      builds.live = [];
      __resetLivePaceForTests();
      vi.spyOn(console, "info").mockImplementation(() => {});
    });

    it("come in over 200 ms with the first picture, and each after it is one frame", async () => {
      await open();
      const built = builds.count;
      send!(of(10));
      expect(last()).toEqual({ ids: ["usb-s"], share: 0, gain: 1 });
      await pass(100);
      expect(last()!.share).toBeGreaterThan(0.2);
      expect(last()!.share).toBeLessThan(1);
      await pass(300);
      expect(last()!.share).toBe(1);

      const before = drawn();
      send!(of(20));
      await pass(500);
      expect(drawn()).toBe(before + 1);
      send!(of(20));
      await pass(500);
      expect(drawn()).toBe(before + 1);
      expect(builds.count).toBe(built);
    });

    it("stay up while none come, and go once it is said that none follow", async () => {
      await open();
      send!(of(10));
      await pass(400);
      const before = drawn();
      await pass(60_000);
      expect(drawn()).toBe(before);
      expect(last()!.share).toBe(1);
      send!(null);
      await pass(400);
      expect(last()).toEqual({ ids: [], share: 0, gain: 1 });
    });

    it("go out with the strips' light when the lights go off", async () => {
      const { rerender } = await open();
      send!(of(10));
      await pass(400);
      send!(null);
      rerender(view(off));
      await pass(300);
      expect(last()).toMatchObject({ ids: ["usb-s"], share: 1 });
      expect(last()!.gain).toBeLessThan(1);
      await pass(1500);
      expect(last()).toEqual({ ids: [], share: 0, gain: 0 });
    });

    it("are drawn over a room built anew, and not in the face that adopts the view", async () => {
      const { rerender, unmount } = await open();
      send!(of(10));
      await pass(400);
      builds.live = [];
      rerender(<RoomView3D config={{ ...config, usbStrips: [strip, { ...strip, stripId: "t", startY: 2, endY: 2 }] }} label="Room" mood={lit} live={live} onFail={() => {}} />);
      await pass(400);
      expect(last()).toEqual({ ids: ["usb-s"], share: 1, gain: 1 });
      unmount();
      expect(send).toBeNull();
      render(<RoomView3D config={config} label="Room" mood={lit} onFail={() => {}} />);
      await pass(400);
      expect(last()!.share).toBe(0);
    });

    /** A context whose pictures take `ms` to be done, by a GPU of its own or, `held`, by this thread. */
    const takes = (ms: number, held = false) => {
      const clock = performance.now.bind(performance);
      let behind = 0;
      vi.spyOn(performance, "now").mockImplementation(() => clock() + behind);
      gl.context = {
        SIGNALED: "done",
        fenceSync: () => ({ at: performance.now() + ms }),
        flush: () => {
          if (held) behind += ms;
        },
        getSyncParameter: (sync: { at: number }) => (performance.now() >= sync.at ? "done" : "not yet"),
        deleteSync: () => {},
      };
    };
    const said = (words: string) => vi.mocked(console.info).mock.calls.filter(([line]) => String(line).includes(words)).length;
    const play = async (pictures: number) => {
      for (let i = 0; i < pictures; i++) {
        send!(of(i % 200));
        await pass(66);
      }
    };

    // Between two pictures the page's own frames are on time, however much of the processor each picture takes.
    it.each([["by a GPU", false], ["by the processor", true]])("get a lighter room at 5 a second where one takes too long %s, and then the still picture", async (_, held) => {
      takes(60, held);
      await open();
      await play(60);
      expect(gl.renderers).toHaveLength(2);
      expect(gl.renderers[1]!.shadowMap.enabled).toBe(false);
      expect(said("5 times a second")).toBe(1);
      expect(last()).toMatchObject({ ids: ["usb-s"], share: 1 });
      await play(80);
      expect(gl.renderers).toHaveLength(2);
      expect(said("still picture")).toBe(1);
    });

    it.each([2, 30])("keep the full room where one is done in %i ms, as a strong GPU half asleep has it", async (ms) => {
      takes(ms);
      await open();
      await play(80);
      expect(gl.renderers).toHaveLength(1);
      expect(said("room 3D")).toBe(0);
    });
  });

  describe("a click in the room", () => {
    const press = (canvas: HTMLCanvasElement, type: string, x: number, y = 10, button = 0) =>
      canvas.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, button, pointerId: 1, bubbles: true }));

    const open = () => {
      const onPick = vi.fn<(id: string | null) => void>();
      render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onPick={onPick} onFail={() => {}} />);
      const canvas = gl.renderers[0]?.domElement as HTMLCanvasElement;
      return { onPick, canvas };
    };

    it("is a press that moves less than 3 px", () => {
      const { onPick, canvas } = open();
      press(canvas, "pointerdown", 10);
      press(canvas, "pointerup", 12, 12);
      expect(onPick).toHaveBeenCalledTimes(1);
    });

    // A trackpad click wobbles a few pixels and is still a click.
    it("is not a drag past 6 px, which turns the room", () => {
      const { onPick, canvas } = open();
      press(canvas, "pointerdown", 10);
      press(canvas, "pointerup", 17);
      expect(onPick).not.toHaveBeenCalled();
    });

    // A view handed to the next face must answer that face: the first one's handlers are gone.
    it("reaches the face that adopted the view, not the one that parked it", async () => {
      const first = vi.fn<(id: string | null) => void>();
      const parked = render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onPick={first} onFail={() => {}} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      parked.unmount();
      const second = vi.fn<(id: string | null) => void>();
      render(<RoomView3D config={DEFAULT_ROOM_MAP} label="Room" onPick={second} onFail={() => {}} />);
      const canvas = gl.renderers[0]?.domElement as HTMLCanvasElement;
      expect(gl.renderers).toHaveLength(1);
      press(canvas, "pointerdown", 10);
      press(canvas, "pointerup", 10);
      expect(second).toHaveBeenCalledTimes(1);
      expect(first).not.toHaveBeenCalled();
    });

    it("is not a secondary button, nor a press the browser cancelled", () => {
      const { onPick, canvas } = open();
      press(canvas, "pointerdown", 10, 10, 2);
      press(canvas, "pointerup", 10, 10, 2);
      press(canvas, "pointerdown", 10);
      press(canvas, "pointercancel", 10);
      press(canvas, "pointerup", 10);
      expect(onPick).not.toHaveBeenCalled();
    });
  });

  describe("a Hue zone", () => {
    // A 1 m cube at the middle of a 6 × 4 × 2.5 m room: x 2.5–3.5, y 1.5–2.5 on the plan, 0.75–1.75 m
    // high. A room size no other test opens, so the camera kept for the session from one of them is
    // not reused.
    const zone: HueZone = { id: "a", name: "Sofa", entertainmentAreaId: "x", centerX: 0, centerY: 0, centerZ: 0, scaleX: 1 / 6, scaleY: 0.25, scaleZ: 0.4, channelIndices: [] };
    const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 6, depthMeters: 4, heightMeters: 2.5 }, zones: [zone] };
    const HELD: ZoneMarks = { active: "a", held: "a", others: [] };

    const open = async (zones: ZoneMarks) => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
      const onPick = vi.fn<(id: string | null) => void>();
      const onPickZone = vi.fn<(zoneId: string) => void>();
      const onChangeZone = vi.fn<(zoneId: string, rect: ZoneRect, resized: boolean, centerZ: number) => boolean>(() => true);
      render(<RoomView3D config={config} label="Room" zones={zones} onPick={onPick} onPickZone={onPickZone} onChangeZone={onChangeZone} onFail={() => {}} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      const canvas = gl.renderers[0]?.domElement as HTMLCanvasElement;
      const camera = gl.orbits[0]!.object as unknown as Camera;
      const at = (x: number, y: number, height = 0) => {
        // The fake renderer never draws, so nothing else brings the camera's matrices up to date.
        camera.updateMatrixWorld();
        const p = new Vector3(x - 3, height, y - 2).project(camera);
        return { x: ((p.x + 1) / 2) * 400, y: ((1 - p.y) / 2) * 400 };
      };
      const press = (type: string, p: { x: number; y: number }, shiftKey = false) =>
        act(() => {
          canvas.dispatchEvent(new PointerEvent(type, { clientX: p.x, clientY: p.y, button: 0, pointerId: 1, bubbles: true, shiftKey }));
        });
      return { onPick, onPickZone, onChangeZone, at, press };
    };

    afterEach(() => vi.restoreAllMocks());

    it("is carried whole from its floor, and written once when let go", async () => {
      const { onChangeZone, at, press } = await open(HELD);
      press("pointerdown", at(3, 2));
      press("pointermove", at(3.25, 2.25));
      press("pointermove", at(3.5, 2.5));
      expect(onChangeZone).not.toHaveBeenCalled();
      press("pointerup", at(3.5, 2.5));
      expect(onChangeZone).toHaveBeenCalledTimes(1);
      const [id, rect, resized] = onChangeZone.mock.calls[0]!;
      expect([id, resized]).toEqual(["a", false]);
      expect(rect.x0).toBeCloseTo(3);
      expect(rect.y1).toBeCloseTo(3);
      expect(rect.x1 - rect.x0).toBeCloseTo(1);
    });

    it("is resized from a corner grip", async () => {
      const { onChangeZone, at, press } = await open(HELD);
      press("pointerdown", at(3.5, 2.5));
      press("pointermove", at(4, 3.2));
      press("pointerup", at(4, 3.2));
      const [, rect, resized] = onChangeZone.mock.calls[0]!;
      expect(resized).toBe(true);
      expect(rect.x0).toBeCloseTo(2.5);
      expect(rect.y0).toBeCloseTo(1.5);
      // It stays square: the deeper pull, 1.7 m, sets the edge.
      expect(rect.x1).toBeCloseTo(4.2);
      expect(rect.y1).toBeCloseTo(3.2);
      // Its bottom stays at -0.4 as it grows to 0.68 of the room's height, so the top rises instead.
      expect(onChangeZone.mock.calls[0]![3]).toBeCloseTo(0.28);
    });

    it("rises with ⇧ from where it was gripped, its floor left where it is", async () => {
      const { onChangeZone, at, press } = await open(HELD);
      press("pointerdown", at(3, 2));
      press("pointermove", at(3, 2, 0.5), true);
      press("pointermove", at(3, 2, 1), true);
      press("pointerup", at(3, 2, 1), true);
      const [, rect, resized, centerZ] = onChangeZone.mock.calls[0]!;
      expect(resized).toBe(false);
      expect([rect.x0, rect.y0, rect.x1, rect.y1].map((v) => Number(v.toFixed(6)))).toEqual([2.5, 1.5, 3.5, 2.5]);
      // Half a metre up: its centre from 1.25 m to 1.75 m of 2.5 m.
      expect(centerZ).toBeCloseTo(0.4);
    });

    it("stops rising where its top meets the ceiling", async () => {
      const { onChangeZone, at, press } = await open(HELD);
      press("pointerdown", at(3, 2));
      press("pointermove", at(3, 2, 0.5), true);
      press("pointermove", at(3, 2, 3), true);
      press("pointerup", at(3, 2, 3), true);
      expect(onChangeZone.mock.calls[0]![3]).toBeCloseTo(0.6);
    });

    it("goes back where it was on Esc, writing nothing", async () => {
      const { onChangeZone, at, press } = await open(HELD);
      press("pointerdown", at(3, 2));
      press("pointermove", at(3.5, 2.5));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      press("pointerup", at(3.5, 2.5));
      expect(onChangeZone).not.toHaveBeenCalled();
    });

    it("goes back where it was when its new place changes nothing", async () => {
      const { onChangeZone, at, press } = await open(HELD);
      const drawn = () => {
        const nodes: unknown[] = [];
        builds.scene!.traverseVisible((node) => nodes.push([node.id, ...node.position.toArray(), ...node.scale.toArray()]));
        return nodes;
      };
      const before = drawn();
      press("pointerdown", at(3, 2));
      press("pointermove", at(3.5, 2.5));
      expect(drawn()).not.toEqual(before);
      press("pointerup", at(3.5, 2.5));
      expect(onChangeZone).toHaveBeenCalledTimes(1);
      expect(drawn()).toEqual(before);
    });

    it("stands at each step it is held at, until the room is built with it there", async () => {
      const dropRef: { current: RoomDropTarget | null } = { current: null };
      const room = (centerX: number): RoomMapConfig => ({ ...config, zones: [{ ...zone, centerX }] });
      const view = (centerX: number) => <RoomView3D config={room(centerX)} label="Room" zones={HELD} dropRef={dropRef} onFail={() => {}} />;
      const { rerender } = render(view(0));
      const rest = () => act(async () => void (await vi.advanceTimersByTimeAsync(300)));
      await rest();
      /** Where along the room's width the zone's cube is drawn, in metres from its middle. */
      const cubes = () => {
        const at: number[] = [];
        builds.scene!.traverseVisible((node) => {
          if (node.type === "LineSegments") at.push(Number(node.getWorldPosition(new Vector3()).x.toFixed(2)));
        });
        return at;
      };
      rerender(view(0.05));
      const built = builds.count;
      for (const centerX of [0.1, 0.15]) {
        dropRef.current!.holdZone("a", { ...zone, centerX });
        rerender(view(centerX));
        expect(cubes()).toEqual([Number((centerX * 3).toFixed(2))]);
      }
      expect(builds.count).toBe(built);
      await rest();
      expect(builds.count).toBe(built + 1);
      expect(cubes()).toEqual([0.45]);
    });

    // A zone only shown for a selected light: a drag over it turns the room, as one over any other floor.
    it("is not carried unless it is itself the selection", async () => {
      const { onChangeZone, at, press } = await open({ active: "a", held: null, others: [] });
      press("pointerdown", at(3, 2));
      press("pointermove", at(3.5, 2.5));
      press("pointerup", at(3.5, 2.5));
      expect(onChangeZone).not.toHaveBeenCalled();
    });

    it("is picked where a click finds only its floor, and the room's empty floor picks nothing", async () => {
      const { onPick, onPickZone, at, press } = await open({ active: null, held: null, others: ["a"] });
      press("pointerdown", at(2.75, 2));
      press("pointerup", at(2.75, 2));
      expect(onPickZone).toHaveBeenCalledWith("a");
      expect(onPick).not.toHaveBeenCalled();
      press("pointerdown", at(0.5, 0.5));
      press("pointerup", at(0.5, 0.5));
      expect(onPick).toHaveBeenCalledWith(null);
    });
  });
  describe("a carried piece", () => {
    // A 1 × 0.6 m sofa in a 5.5 × 3.5 m room no other test opens, its right side 3 cm off the wall at 5.5.
    const sofa = { id: "s", type: "sofa" as const, x: 2, y: 1.5, width: 1, height: 0.6 };
    const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5.5, depthMeters: 3.5, heightMeters: 2.5 }, furniture: [sofa], tvAnchor: undefined, hueChannels: [] };

    const open = async (props: Partial<React.ComponentProps<typeof RoomView3D>> = {}, land: (id: string, x: number, z: number) => RoomMapConfig = () => props.config ?? config) => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
      const onMovePiece = vi.fn<(id: string, x: number, z: number) => boolean>();
      // The map as its owner keeps it: a landing that changes nothing hands the same one back.
      const Owner = () => {
        const [room, setRoom] = useState(props.config ?? config);
        onMovePiece.mockImplementation((...landing) => {
          setRoom(land(...landing));
          return true;
        });
        return <RoomView3D label="Room" selectedId="furniture-s" onPick={() => {}} onMovePiece={onMovePiece} onFail={() => {}} {...props} config={room} />;
      };
      render(<Owner />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      const canvas = gl.renderers[0]?.domElement as HTMLCanvasElement;
      const camera = gl.orbits[0]!.object as unknown as Camera;
      const at = (x: number, y: number, height: number) => {
        camera.updateMatrixWorld();
        const p = new Vector3(x - 2.75, height, y - 1.75).project(camera);
        return { x: ((p.x + 1) / 2) * 400, y: ((1 - p.y) / 2) * 400 };
      };
      const press = (type: string, p: { x: number; y: number }, altKey = false, button = 0, shiftKey = false) =>
        act(() => {
          canvas.dispatchEvent(new PointerEvent(type, { clientX: p.x, clientY: p.y, button, pointerId: 1, bubbles: true, altKey, shiftKey }));
        });
      return { onMovePiece, at, press };
    };

    afterEach(() => vi.restoreAllMocks());

    it("goes flush against the wall it is brought to", async () => {
      const { onMovePiece, at, press } = await open();
      press("pointerdown", at(2.5, 1.8, 0.2));
      press("pointermove", at(3.5, 1.8, 0.2));
      // Its right side 3 cm short of the wall at 5.5.
      press("pointermove", at(4.97, 1.8, 0.2));
      press("pointerup", at(4.97, 1.8, 0.2));
      // Its middle half a metre in from the wall: 5 on the plan, 2.25 in the scene.
      expect(onMovePiece.mock.calls[0]![1]).toBeCloseTo(2.25);
    });

    // It went through and was let go outside: a group stopped there, one piece alone did not.
    it("stops at an inner wall on the way, and is let go there", async () => {
      const ell = { ...config, footprint: [{ x: 0, y: 0 }, { x: 3.6, y: 0 }, { x: 3.6, y: 2.4 }, { x: 5.5, y: 2.4 }, { x: 5.5, y: 3.5 }, { x: 0, y: 3.5 }] };
      const { onMovePiece, at, press } = await open({ config: ell });
      press("pointerdown", at(2.5, 1.8, 0.2));
      press("pointermove", at(4.6, 1.8, 0.2), true);
      press("pointerup", at(4.6, 1.8, 0.2), true);
      // Its right side at 3.6, so its middle at 3.1 on the plan.
      expect(onMovePiece.mock.calls[0]!.slice(1, 3)).toEqual([expect.closeTo(0.35), expect.closeTo(0.05)]);
    });

    // It lifted and followed the pointer, then jumped back when the landing was refused.
    it("stays where it is while locked: the press turns the room", async () => {
      const { onMovePiece, at, press } = await open({ selectedLocked: true });
      const scene = builds.scene!;
      const before = scene.children.length;
      press("pointerdown", at(2.5, 1.8, 0.2));
      press("pointermove", at(3.5, 1.8, 0.2));
      expect(scene.children).toHaveLength(before);
      press("pointerup", at(3.5, 1.8, 0.2));
      expect(onMovePiece).not.toHaveBeenCalled();
    });

    it.each([
      [false, ["tv"]],
      [true, []],
    ])("takes the screen along with its desk, unless the screen is locked: %s", async (locked, riders) => {
      const desk = { ...sofa, type: "table" as const, variant: "desk" as const, width: 1.6, height: 0.7 };
      const tv = { x: 2.45, y: 1.6, width: 0.7, height: 0.1, locked };
      const { onMovePiece, at, press } = await open({ config: { ...config, furniture: [desk], tvAnchor: tv } });
      press("pointerdown", at(2.3, 2.1, 0.7));
      press("pointermove", at(3, 2.1, 0.7));
      press("pointerup", at(3, 2.1, 0.7));
      expect(onMovePiece).toHaveBeenCalledTimes(1);
      expect((onMovePiece.mock.calls[0] as unknown[])[4]).toEqual(riders);
    });

    describe("that is a strip on a pole", () => {
      const wound = { stripId: "w", startX: 1.5, startY: 2, endX: 1.5, endY: 2, ledCount: 180, ledsPerMeter: 60, wrap: { diameterMeters: 0.1, turns: 8 } };
      const room: RoomMapConfig = { ...config, furniture: [], usbStrips: [wound], structures: [{ id: "c", kind: "column", x: 2.75, y: 1.2, width: 0.4, depth: 0.4 }] };
      const openWound = (config = room) =>
        open({ config, selectedId: "usb-w" }, (id, x, z) => ({ ...config, ...landCarried(config, id, x + 2.75, z + 1.75, 0, { hueAreaId: null }) }));
      /** Where the strip's LEDs are drawn on the plan, and its pole. */
      const seen = () => {
        const [leds, poles]: [Vector3[][], Box3[]] = [[], []];
        builds.scene!.updateMatrixWorld(true);
        builds.scene!.traverse((node) => {
          for (let up: Object3D | null = node; up; up = up.parent) if (!up.visible && !(up instanceof InstancedMesh)) return;
          if (node instanceof InstancedMesh) {
            const at = new Matrix4();
            leds.push(Array.from({ length: node.count }, (_, i) => (node.getMatrixAt(i, at), new Vector3().setFromMatrixPosition(at.premultiply(node.matrixWorld)))));
          } else if (node instanceof Mesh && node.geometry.type === "CylinderGeometry") poles.push(new Box3().setFromObject(node));
        });
        const box = new Box3().setFromPoints(leds.flat());
        return { strips: leds.length, x: (box.min.x + box.max.x) / 2 + 2.75, wide: box.max.x - box.min.x, low: box.min.y, poles };
      };

      it("slides with its pole, and is drawn round a column of the room as soon as it is over it", async () => {
        const { onMovePiece, at, press } = await openWound();
        press("pointerdown", at(1.5, 2, 0.8));
        press("pointermove", at(2.2, 1.6, 0.8), true);
        expect(seen()).toMatchObject({ strips: 1, x: expect.closeTo(2.2, 2), wide: expect.closeTo(0.1, 1) });
        expect(seen().poles[0]!.min.x + 2.75).toBeCloseTo(2.15, 2);
        // With snapping on too: in line with the room's middle, it shows no line to that.
        press("pointermove", at(2.8, 1.1, 0.8));
        expect(builds.scene!.getObjectByName("snap-guides")?.visible).toBe(false);
        // Its own pole is gone, and the tape goes round all of the column's 40 cm.
        expect(seen()).toMatchObject({ strips: 1, poles: [], x: expect.closeTo(2.75, 2), wide: expect.closeTo(0.4, 1) });
        press("pointermove", at(2.2, 1.6, 0.8), true);
        expect(seen()).toMatchObject({ strips: 1, x: expect.closeTo(2.2, 2), wide: expect.closeTo(0.1, 1) });
        press("pointermove", at(2.8, 1.1, 0.8), true);
        press("pointerup", at(2.8, 1.1, 0.8), true);
        expect(onMovePiece).toHaveBeenCalledTimes(1);
        expect(seen()).toMatchObject({ strips: 1, x: expect.closeTo(2.75, 2) });
        await act(async () => void (await vi.advanceTimersByTimeAsync(400)));
        expect(seen()).toMatchObject({ strips: 1, poles: [], x: expect.closeTo(2.75, 2) });
      });

      // It was held as wide as the column, with no pole, and met the walls by that.
      it("taken off a column is on the pole it lands on at once, marked, raised and caught at the walls by that", async () => {
        const round = { ...room, usbStrips: [{ ...wound, startX: 2.75, endX: 2.75, startY: 1.2, endY: 1.2 }] };
        const { onMovePiece, at, press } = await openWound(round);
        /** The frame round what is carried: its middle and how wide and high it is. */
        const frame = () => {
          const boxes: { wide: number; high: number; top: number }[] = [];
          builds.scene!.updateMatrixWorld(true);
          builds.scene!.traverseVisible((node) => {
            if (node.type !== "LineSegments" || node.renderOrder !== 14) return;
            const box = new Box3().setFromBufferAttribute((node as Mesh).geometry.getAttribute("position") as BufferAttribute).applyMatrix4(node.matrixWorld);
            boxes.push({ wide: box.max.x - box.min.x, high: box.max.y - box.min.y, top: box.max.y });
          });
          return boxes;
        };
        const from = 0.98;
        press("pointerdown", at(2.75, 1.2, from));
        press("pointermove", at(1.5, 2, from), true);
        expect(seen()).toMatchObject({ strips: 1, x: expect.closeTo(1.5, 2), wide: expect.closeTo(0.1, 1) });
        expect(seen().poles[0]!.min.x + 2.75).toBeCloseTo(1.45, 2);
        expect(frame()).toEqual([{ wide: expect.closeTo(0.108, 2), high: expect.closeTo(1.65, 1), top: expect.closeTo(1.73, 1) }]);
        // With snapping on, 3 cm short of the wall its own side goes to: the pole stands at it.
        press("pointermove", at(0.08, 2, from));
        expect(seen().poles[0]!.min.x + 2.75).toBeCloseTo(0, 2);
        press("pointermove", at(1.5, 2, from), true);
        // Up as far as the ceiling lets the pole's tape, not the column's.
        press("pointermove", at(1.5, 2, from), false, 0, true);
        press("pointermove", at(1.5, 2, from + 5), false, 0, true);
        expect(frame()[0]!.top).toBeCloseTo(2.5, 1);
        press("pointermove", at(1.5, 2, from), false, 0, true);
        // The first move without ⇧ takes hold of it anew.
        press("pointermove", at(1.5, 2, from), true);
        press("pointermove", at(0.08, 2, from));
        press("pointerup", at(0.08, 2, from));
        expect(onMovePiece).toHaveBeenCalledTimes(1);
        await act(async () => void (await vi.advanceTimersByTimeAsync(400)));
        expect(seen()).toMatchObject({ strips: 1, wide: expect.closeTo(0.1, 1) });
        expect(seen().poles[0]!.min.x + 2.75).toBeCloseTo(0, 2);
      });

      it("keeps its pole on the floor while it is raised, and goes back where it was on Esc", async () => {
        const { onMovePiece, at, press } = await openWound();
        const before = seen();
        const parts = builds.scene!.children.length;
        press("pointerdown", at(1.5, 2, 0.8));
        press("pointermove", at(1.5, 2, 1), false, 0, true);
        press("pointermove", at(1.5, 2, 1.2), false, 0, true);
        const raised = seen();
        expect(raised.strips).toBe(1);
        expect(raised.low).toBeGreaterThan(before.low + 0.15);
        expect(raised.poles[0]!.min.y).toBeCloseTo(0, 6);
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        press("pointerup", at(1.5, 2, 1.2), false, 0, true);
        expect(onMovePiece).not.toHaveBeenCalled();
        expect(seen()).toEqual(before);
        // Nothing the carry put in the scene is left there.
        expect(builds.scene!.children.length).toBe(parts);
      });
    });

    it("asks for its menu on a right-click, and not after a right-drag, which moves the view", async () => {
      const onMenu = vi.fn<(id: string, x: number, y: number) => void>();
      const { at, press } = await open({ onMenu });
      const p = at(2.5, 1.8, 0.2);
      press("pointerdown", p, false, 2);
      press("pointerup", { x: p.x + 40, y: p.y }, false, 2);
      expect(onMenu).not.toHaveBeenCalled();
      press("pointerdown", p, false, 2);
      press("pointerup", p, false, 2);
      expect(onMenu).toHaveBeenCalledWith("furniture-s", p.x, p.y);
    });

    // macOS sends it as the left button with Ctrl down; it picked the piece and opened no menu.
    it.each([[true], [false]])("takes a Ctrl+click as a right-click on a Mac only: %s", async (mac) => {
      keys.mac = mac;
      const onMenu = vi.fn<(id: string, x: number, y: number) => void>();
      const onPick = vi.fn<(id: string | null) => void>();
      const { at } = await open({ onMenu, onPick });
      const canvas = gl.renderers[0]!.domElement;
      const p = at(2.5, 1.8, 0.2);
      const send = (type: string, ctrlKey: boolean) =>
        act(() => void canvas.dispatchEvent(new PointerEvent(type, { clientX: p.x, clientY: p.y, button: 0, pointerId: 1, bubbles: true, ctrlKey })));
      send("pointerdown", true);
      // Ctrl may go up before the button does.
      send("pointerup", false);
      expect(onMenu.mock.calls).toEqual(mac ? [["furniture-s", p.x, p.y]] : []);
      expect(onPick.mock.calls).toEqual(mac ? [] : [["furniture-s"]]);

      onPick.mockClear();
      onMenu.mockClear();
      send("pointerdown", false);
      send("pointerup", false);
      expect(onPick).toHaveBeenCalledWith("furniture-s");
      expect(onMenu).not.toHaveBeenCalled();
      keys.mac = false;
    });

    it("moves free while ⌥ is held", async () => {
      const { onMovePiece, at, press } = await open();
      press("pointerdown", at(2.5, 1.8, 0.2));
      press("pointermove", at(3.5, 1.8, 0.2), true);
      press("pointermove", at(4.97, 1.8, 0.2), true);
      press("pointerup", at(4.97, 1.8, 0.2), true);
      expect(onMovePiece.mock.calls[0]![1]).toBeCloseTo(2.22, 1);
      expect(onMovePiece.mock.calls[0]![1]).toBeLessThan(2.24);
    });

    it("turns the carried piece by 15° with R and by 90° with ⇧R, as they turn a piece at rest", async () => {
      const { onMovePiece, at, press } = await open();
      press("pointerdown", at(2.5, 1.8, 0.2));
      press("pointermove", at(3.5, 1.8, 0.2));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "r" }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "R", shiftKey: true }));
      press("pointerup", at(3.5, 1.8, 0.2));
      expect((onMovePiece.mock.calls[0] as unknown[])[3]).toBe(105);
    });

    it("turns it by the key in R's place on a keyboard that prints no Latin letter there", async () => {
      const { onMovePiece, at, press } = await open();
      press("pointerdown", at(2.5, 1.8, 0.2));
      press("pointermove", at(3.5, 1.8, 0.2));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "к", code: "KeyR" }));
      press("pointerup", at(3.5, 1.8, 0.2));
      expect((onMovePiece.mock.calls[0] as unknown[])[3]).toBe(15);
    });

    /** What the merged meshes hold, a lifted piece's points folded away. */
    const drawnPoints = () => {
      const points: number[] = [];
      builds.scene!.traverse((node) => {
        if (node instanceof Mesh && node.parent === builds.scene) points.push(...(node.geometry.getAttribute("position").array as Float32Array));
      });
      return points;
    };

    // Carried into a corner it already stands in, it is clamped back to its own place and no new room comes.
    it("goes back to where it stood when its landing changes nothing, and can be carried again", async () => {
      const { onMovePiece, at, press } = await open();
      const before = drawnPoints();
      const count = builds.scene!.children.length;
      for (const carry of [1, 2]) {
        press("pointerdown", at(2.5, 1.8, 0.2));
        press("pointermove", at(3.5, 1.8, 0.2));
        expect(drawnPoints()).not.toEqual(before);
        expect(builds.scene!.getObjectByName("snap-guides")).toBeDefined();
        press("pointerup", at(4.97, 1.8, 0.2));
        expect(onMovePiece).toHaveBeenCalledTimes(carry);
        expect(drawnPoints()).toEqual(before);
        expect(builds.scene!.children).toHaveLength(count);
      }
    });

    it("stays where it was let go until the room is built with it there", async () => {
      const { at, press } = await open({}, (_, x) => ({ ...config, furniture: [{ ...sofa, x: x + 2.75 - 0.5 }] }));
      const was = builds.scene!;
      builds.count = 0;
      press("pointerdown", at(2.5, 1.8, 0.2));
      press("pointermove", at(3.5, 1.8, 0.2));
      press("pointerup", at(3.5, 1.8, 0.2));
      expect(builds.count).toBe(1);
      expect(builds.scene).not.toBe(was);
    });
  });

  describe("a group", () => {
    const sofa = { id: "s", type: "sofa" as const, x: 2, y: 1.5, width: 1, height: 0.6 };
    const chair = { id: "c", type: "chair" as const, x: 0.6, y: 2.4, width: 0.6, height: 0.6 };
    const config: RoomMapConfig = {
      ...DEFAULT_ROOM_MAP,
      dimensions: { widthMeters: 5.7, depthMeters: 3.7, heightMeters: 2.5 },
      furniture: [sofa, chair],
      tvAnchor: undefined,
      hueChannels: [{ channelIndex: 0, x: 0.7, y: 0.7, z: 0 }],
      structures: [{ id: "p", kind: "picture", x: 1.5, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 }],
    };
    const all = new Map([["furniture-s", true], ["furniture-c", true], ["hue-0", true], ["picture-p", true]]);
    type Props = Partial<React.ComponentProps<typeof RoomView3D>>;

    const open = async (props: Props = {}, room = config) => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 600));
      const onMovePiece = vi.fn<() => boolean>(() => true);
      const onMoveGroup = vi.fn<(dx: number, dz: number, riders: readonly string[]) => boolean>(() => true);
      const onPick = vi.fn<(id: string | null, additive?: boolean) => void>();
      const families = new Map();
      const strips: LedStrip[] = [];
      const view = (map: RoomMapConfig, more: Props = {}) => (
        <RoomView3D label="Room" selectedId="furniture-s" group={all} lampFamilies={families} strips={strips} onPick={onPick} onMovePiece={onMovePiece} onMoveGroup={onMoveGroup} onFail={() => {}} {...props} {...more} config={map} />
      );
      const { rerender } = render(view(room));
      const rest = () => act(async () => void (await vi.advanceTimersByTimeAsync(300)));
      await rest();
      const canvas = gl.renderers[0]!.domElement;
      const camera = gl.orbits[0]!.object as unknown as Camera;
      const at = (x: number, y: number, height: number) => {
        camera.updateMatrixWorld();
        const p = new Vector3(x - 2.85, height, y - 1.85).project(camera);
        return { x: ((p.x + 1) / 2) * 600, y: ((1 - p.y) / 2) * 600 };
      };
      const press = (type: string, p: { x: number; y: number }, shiftKey = false, altKey = true) =>
        act(() => void canvas.dispatchEvent(new PointerEvent(type, { clientX: p.x, clientY: p.y, button: 0, pointerId: 1, bubbles: true, altKey, shiftKey })));
      return { onMovePiece, onMoveGroup, onPick, at, press, rest, show: (map: RoomMapConfig, more?: Props) => rerender(view(map, more)) };
    };
    const onSofa = [2.5, 1.8, 0.2] as const;
    const onChair = [0.9, 2.7, 0.3] as const;
    /** The floor bands round what is picked, by where each stands in the scene. */
    const bands = () => {
      const found: number[][] = [];
      builds.scene!.updateMatrixWorld(true);
      builds.scene!.traverse((node) => {
        const mesh = node as Mesh;
        if (mesh.geometry?.name === "floorBand" && mesh.rotation.x !== 0 && mesh.visible) found.push(mesh.getWorldPosition(new Vector3()).toArray().map((v) => Math.round(v * 100) / 100));
      });
      return found.map(([x, , z]) => [x, z]);
    };

    it("says ⇧ with a click on a piece, and not on the floor", async () => {
      const { at, press, onPick } = await open({ group: null });
      for (const type of ["pointerdown", "pointerup"]) press(type, at(...onChair), true);
      for (const type of ["pointerdown", "pointerup"]) press(type, at(4.5, 3.4, 0), true);
      expect(onPick.mock.calls).toEqual([["furniture-c", true], [null]]);
    });

    it("is marked whole, and no more once it is let go", async () => {
      const { show } = await open();
      const marks = bands();
      expect(marks).toContainEqual([-0.35, -0.05]);
      expect(marks).toContainEqual([-1.95, 0.85]);
      act(() => show(config, { group: null, selectedId: null }));
      expect(bands()).toEqual([]);
    });

    it("is carried by any of it that moves, and lands as one", async () => {
      const { onMovePiece, onMoveGroup, at, press } = await open();
      const [from, to] = [at(...onChair), at(onChair[0] + 0.5, onChair[1] + 0.3, onChair[2])];
      press("pointerdown", from);
      press("pointermove", to);
      // The marks go along, the lamp's ahead of the lamp itself.
      expect(bands()).toContainEqual([0.15, 0.25]);
      press("pointerup", to);
      expect(onMovePiece).not.toHaveBeenCalled();
      const [dx, dz, riders] = onMoveGroup.mock.calls[0]!;
      expect([dx, dz]).toEqual([expect.closeTo(0.5), expect.closeTo(0.3)]);
      expect(riders).toEqual(["furniture-s"]);
    });

    // It stayed hanging where the desk had been, unless the desk itself was what was taken hold of.
    it("takes along what rides on any of it", async () => {
      const desk = { id: "d", type: "table" as const, variant: "desk" as const, x: 3.4, y: 0.2, width: 1.4, height: 0.7 };
      const speaker = { id: "sp", type: "other" as const, variant: "speaker" as const, x: 3.5, y: 0.3, width: 0.17, height: 0.2 };
      const map: RoomMapConfig = { ...config, furniture: [chair, desk, speaker], tvAnchor: { x: 3.8, y: 0.25, width: 0.6, height: 0.05, screenKind: "monitor" } };
      const { onMoveGroup, at, press } = await open({ selectedId: "furniture-c", group: new Map([["furniture-d", true], ["furniture-c", true]]) }, map);
      const to = at(onChair[0] + 0.5, onChair[1] + 0.3, onChair[2]);
      press("pointerdown", at(...onChair));
      press("pointermove", to);
      press("pointerup", to);
      const [dx, dz, riders] = onMoveGroup.mock.calls[0]!;
      expect([dx, dz]).toEqual([expect.closeTo(0.5), expect.closeTo(0.3)]);
      expect([...riders].sort()).toEqual(["furniture-d", "furniture-sp", "tv"]);
    });

    it("meets no guide where something it carries stood", async () => {
      const desk = { id: "d", type: "table" as const, variant: "desk" as const, x: 1.7, y: 0.2, width: 1.4, height: 0.7 };
      const map: RoomMapConfig = { ...config, furniture: [chair, desk], hueChannels: [], tvAnchor: { x: 1.9, y: 0.25, width: 0.6, height: 0.05, screenKind: "monitor" } };
      const { onMoveGroup, at, press } = await open({ selectedId: "furniture-c", group: new Map([["furniture-d", true], ["furniture-c", true]]) }, map);
      // Its middle 3 cm short of where the monitor's was.
      const to = at(onChair[0] + 1.27, onChair[1], onChair[2]);
      press("pointerdown", at(...onChair), false, false);
      press("pointermove", to, false, false);
      press("pointerup", to, false, false);
      expect(onMoveGroup.mock.calls[0]![0]).toBeCloseTo(1.27);
    });

    it("stops on the way where the first of it meets a wall, and lands there", async () => {
      const { onMoveGroup, at, press } = await open();
      press("pointerdown", at(...onSofa));
      const past = at(onSofa[0] - 2.4, onSofa[1], onSofa[2]);
      press("pointermove", past);
      // The chair, 0.6 m from the left wall, stands against it.
      expect(bands()).toContainEqual([-2.55, 0.85]);
      press("pointerup", past);
      expect(onMoveGroup.mock.calls[0]!.slice(0, 2)).toEqual([expect.closeTo(-0.6), expect.closeTo(0)]);
    });

    it("is not turned by R nor raised by ⇧ on the way", async () => {
      const { onMoveGroup, at, press } = await open();
      press("pointerdown", at(...onSofa));
      const to = at(onSofa[0] + 0.5, onSofa[1], onSofa[2]);
      press("pointermove", to, true);
      const key = new KeyboardEvent("keydown", { key: "r", bubbles: true, cancelable: true });
      window.dispatchEvent(key);
      // Kept from the editor too, which would turn the stored piece under the carry.
      expect(key.defaultPrevented).toBe(true);
      press("pointerup", to, true);
      expect(onMoveGroup.mock.calls[0]!.slice(0, 2)).toEqual([expect.closeTo(0.5), expect.closeTo(0)]);
    });

    it("goes back with Esc, and turns the room under a press on a locked one or on another piece", async () => {
      const locked = new Map([["furniture-s", true], ["furniture-c", false]]);
      const { onMoveGroup, at, press } = await open({ group: locked });
      const before = bands();
      press("pointerdown", at(...onChair));
      press("pointermove", at(1.5, 2.7, 0.3));
      press("pointerup", at(1.5, 2.7, 0.3));
      expect(onMoveGroup).not.toHaveBeenCalled();
      press("pointerdown", at(...onSofa));
      press("pointermove", at(3, 1.8, 0.2));
      expect(bands()).not.toEqual(before);
      act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
      expect(bands()).toEqual(before);
      expect(onMoveGroup).not.toHaveBeenCalled();
    });

    // Built again only as the steps rest, the group stood still for as long as the key was held.
    it("steps in place with a held arrow, its marks with it, and is built once the steps rest", async () => {
      const { show, rest } = await open();
      builds.count = 0;
      const step = (n: number): RoomMapConfig => ({ ...config, furniture: config.furniture.map((f) => ({ ...f, x: f.x + n * 0.1 })), hueChannels: [{ ...config.hueChannels[0]!, x: 0.7 + (n * 0.2) / 5.7 }] });
      for (let n = 1; n <= 5; n++) act(() => show(step(n)));
      expect(builds.count).toBe(0);
      expect(bands()).toContainEqual([0.15, -0.05]);
      expect(bands()).toContainEqual([-1.45, 0.85]);
      // Picked while they wait, the mark is on the piece as it is drawn.
      act(() => show(step(5), { selectedId: "furniture-c" }));
      expect(bands()).toContainEqual([-1.45, 0.85]);
      await rest();
      expect(builds.count).toBe(1);
      expect((builds.last as RoomMapConfig).furniture[0]!.x).toBeCloseTo(2.5);
      expect(bands()).toContainEqual([0.15, -0.05]);
    });

    describe("with a strip round a column of the room in it", () => {
      const wound = { stripId: "w", startX: 3.6, startY: 1.2, endX: 3.6, endY: 1.2, ledCount: 180, ledsPerMeter: 60, wrap: { diameterMeters: 0.1, turns: 8 } };
      const plant = { id: "f", type: "plant" as const, x: 1.4, y: 1.3, width: 0.45, height: 0.45 };
      const map: RoomMapConfig = { ...config, furniture: [plant], hueChannels: [], usbStrips: [wound], structures: [{ id: "k", kind: "column", x: 3.6, y: 1.2, width: 0.4, depth: 0.4 }] };
      const both: Props = { selectedId: "usb-w", group: new Map([["furniture-f", true], ["usb-w", true]]) };
      const onPlant = [1.6, 1.5, 0.3] as const;
      /** Each strip as its LEDs are drawn, by its middle and how wide it is, on the plan, and the poles there. */
      const seen = () => {
        const [strips, poles]: [number[][], number[]] = [[], []];
        const box = new Box3();
        const two = (v: number) => Math.round(v * 100) / 100;
        builds.scene!.updateMatrixWorld(true);
        builds.scene!.traverse((node) => {
          // The LEDs are drawn from close by alone.
          for (let up: Object3D | null = node; up; up = up.parent) if (!up.visible && !(up instanceof InstancedMesh)) return;
          if (node instanceof InstancedMesh) {
            const at = new Matrix4();
            box.setFromPoints(Array.from({ length: node.count }, (_, i) => (node.getMatrixAt(i, at), new Vector3().setFromMatrixPosition(at.premultiply(node.matrixWorld)))));
            strips.push([two((box.min.x + box.max.x) / 2 + 2.85), two(box.max.x - box.min.x)]);
          } else if (node instanceof Mesh && node.geometry.type === "CylinderGeometry" && box.setFromObject(node).max.y > 1.2) poles.push(two((box.min.x + box.max.x) / 2 + 2.85));
        });
        return { strips, poles };
      };

      // It was carried as it was built: a coil 40 cm wide, with nothing in it.
      it.each<[string, string, readonly [number, number, number]]>([
        ["the plant", "furniture-f", onPlant],
        ["the strip itself", "usb-w", [3.6, 1.2, 0.98]],
      ])("carried by %s it stands on its own pole as soon as it is off the column, and round it again when brought back", async (_, selectedId, from) => {
        const { onMoveGroup, at, press, show, rest } = await open({ ...both, selectedId }, map);
        const home = seen();
        expect(home).toEqual({ strips: [[3.6, 0.4]], poles: [] });
        const to = (dx: number) => at(from[0] + dx, from[1], from[2]);
        press("pointerdown", at(...from));
        press("pointermove", to(0.8));
        expect(seen()).toEqual({ strips: [[4.4, expect.closeTo(0.11, 1)]], poles: [4.4] });
        // Its mark is round the pole, and the plant's went with it.
        expect(bands().map(([x]) => x).sort()).toEqual([-0.43, 1.55].map((x) => expect.closeTo(x, 1)));
        press("pointermove", to(0.03));
        expect(seen()).toEqual(home);
        press("pointermove", to(0.8));
        const carried = seen();
        press("pointerup", to(0.8));
        const by = onMoveGroup.mock.calls[0]!;
        expect(by.slice(0, 2)).toEqual([expect.closeTo(0.8), expect.closeTo(0)]);
        // What is built is what was carried.
        const landed = { ...map, ...carryGroup(map, new Set(["furniture-f", "usb-w"]), null, by[0], by[1]) };
        act(() => show(landed));
        await rest();
        expect(seen()).toEqual(carried);
      });

      it("goes back on the column with Esc, and nothing of the carry is left", async () => {
        const { onMoveGroup, at, press } = await open(both, map);
        const [home, marks, parts] = [seen(), bands(), builds.scene!.children.length];
        press("pointerdown", at(...onPlant));
        press("pointermove", at(onPlant[0] + 0.8, onPlant[1], onPlant[2]));
        act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
        expect([seen(), bands(), builds.scene!.children.length]).toEqual([home, marks, parts]);
        expect(onMoveGroup).not.toHaveBeenCalled();
      });

      it("is drawn round a column it is carried over from its own pole", async () => {
        const free = { ...map, usbStrips: [{ ...wound, startX: 2.6, endX: 2.6 }] };
        const { at, press } = await open(both, free);
        press("pointerdown", at(...onPlant));
        press("pointermove", at(onPlant[0] + 0.4, onPlant[1], onPlant[2]));
        expect(seen()).toMatchObject({ strips: [[3, expect.closeTo(0.11, 1)]], poles: [3] });
        press("pointermove", at(onPlant[0] + 0.95, onPlant[1], onPlant[2]));
        expect(seen()).toEqual({ strips: [[3.6, 0.4]], poles: [] });
      });
    });
  });

  describe("a strip shaped by its squares", () => {
    const strip: UsbStripPlacement = { stripId: "s", startX: 2, startY: 2, corners: [{ x: 3.5, y: 2 }], endX: 3.5, endY: 3, ledCount: 75, ledsPerMeter: 30, mountHeightMeters: 0.4 };
    const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5.6, depthMeters: 3.6, heightMeters: 2.5 }, tvAnchor: undefined, hueChannels: [], usbStrips: [strip] };
    type Props = Partial<React.ComponentProps<typeof RoomView3D>>;

    const open = async (props: Props = {}, take = true, [w, h] = [800, 800]) => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, w, h));
      const { widthMeters, depthMeters } = (props.config ?? config).dimensions;
      const onChangeStrip = vi.fn<(strip: UsbStripPlacement) => boolean>();
      const onPickPoint = vi.fn<(stripId: string, point: number, of: number) => void>();
      const onPick = vi.fn<(id: string | null) => void>();
      const onMovePiece = vi.fn<() => boolean>(() => false);
      const Owner = (more: Props) => {
        const [room, setRoom] = useState(props.config ?? config);
        const [point, setPoint] = useState<number | null>(null);
        const shaped = useMemo(() => ({ stripId: "s", point }), [point]);
        onChangeStrip.mockImplementation((next) => {
          if (take) setRoom({ ...room, usbStrips: [next] });
          return true;
        });
        onPickPoint.mockImplementation((_, next) => setPoint(next));
        return <RoomView3D label="Room" selectedId="usb-s" shaped={shaped} onPick={onPick} onMovePiece={onMovePiece} onChangeStrip={onChangeStrip} onPickPoint={onPickPoint} onFail={() => {}} {...props} config={room} {...more} />;
      };
      const { rerender } = render(<Owner />);
      const again = (more: Props) => rerender(<Owner {...more} />);
      await rest(200);
      const canvas = gl.renderers[0]!.domElement;
      const camera = gl.orbits[0]!.object as unknown as Camera;
      const at = (x: number, y: number, height = 0.4) => {
        camera.updateMatrixWorld();
        const p = new Vector3(x - widthMeters / 2, height, y - depthMeters / 2).project(camera);
        return { x: ((p.x + 1) / 2) * w, y: ((1 - p.y) / 2) * h };
      };
      const press = (type: string, p: { x: number; y: number }, init: PointerEventInit = {}) =>
        act(() => {
          canvas.dispatchEvent(new PointerEvent(type, { clientX: p.x, clientY: p.y, button: 0, pointerId: 1, bubbles: true, ...init }));
        });
      const drag = (from: { x: number; y: number }, to: { x: number; y: number }, init: PointerEventInit = {}) => {
        press("pointerdown", from, init);
        press("pointermove", { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, init);
        press("pointermove", to, init);
      };
      const orbit = gl.orbits[0]! as unknown as { enabled?: boolean; addEventListener: ReturnType<typeof vi.fn> };
      const opened = { position: camera.position.clone(), quaternion: camera.quaternion.clone() };
      /** The camera brought round, as a turn by hand does, or back, and the frame it asks for. */
      const turn = async (to: { azimuth: number; polar: number } | null) => {
        if (to) {
          camera.position.setFromSphericalCoords(14, to.polar, to.azimuth);
          camera.lookAt(0, 0.75, 0);
        } else {
          camera.position.copy(opened.position);
          camera.quaternion.copy(opened.quaternion);
        }
        act(() => {
          for (const [type, run] of orbit.addEventListener.mock.calls) if (type === "change") (run as () => void)();
        });
        await rest(50);
      };
      return { onChangeStrip, onPickPoint, onPick, onMovePiece, at, press, drag, canvas, again, orbit, turn };
    };
    const rest = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    /** The squares are a picture of their own, drawn over the room's in the same frame. */
    const shown = () => {
      const scene = gl.renderers[0]!.render.mock.lastCall![0] as Object3D;
      return scene === builds.scene ? 0 : (scene.children[0] as InstancedMesh).count;
    };
    /** What the tape is drawn as: its LEDs, and how far each leg's tape is from the last. */
    const tapes = () => {
      const lengths: number[] = [];
      builds.scene!.traverseVisible((o) => {
        if (o instanceof Mesh && !(o instanceof InstancedMesh) && (o.material as { toneMapped: boolean }).toneMapped === false && o.geometry.type === "BoxGeometry") lengths.push((o.geometry as BoxGeometry).parameters.width);
      });
      return lengths.map((l) => Number(l.toFixed(2)));
    };

    // Three points of two squares each, two hollow ones of three.
    it("shows a square on each point and a hollow one on each leg, and only while the room edits", async () => {
      await open();
      expect(shown()).toBe(3 * 2 + 2 * 3);
      cleanup();
      __closeParkedRoomViewForTests();
      gl.orbits = [];
      gl.renderers = [];
      await open({ shaped: null });
      expect(shown()).toBe(0);
    });

    it("moves the point whose square is dragged, its tape drawn as it goes, and writes it once", async () => {
      const { onChangeStrip, onPickPoint, onPick, onMovePiece, at, press, drag } = await open();
      const count = builds.count;
      drag(at(3.5, 3), at(4.5, 3.2), { altKey: true });
      expect(tapes()).toEqual([1.5, 1.0]);
      // The points' alone while one moves, under the tag that says how much tape is over.
      await rest(50);
      expect(shown()).toBe(6);
      const [squares, guides] = (gl.renderers[0]!.render.mock.lastCall![0] as Object3D).children;
      expect(guides!.name).toBe("snap-guides");
      expect(Math.max(...guides!.children.map((o) => o.renderOrder))).toBeGreaterThan(squares!.renderOrder);
      expect(onChangeStrip).not.toHaveBeenCalled();
      press("pointerup", at(4.5, 3.2), { altKey: true });
      expect(onChangeStrip).toHaveBeenCalledTimes(1);
      expect(onChangeStrip.mock.calls[0]![0]).toMatchObject({ startX: 2, corners: [{ x: 3.5, y: 2 }], endX: expect.closeTo(4.5, 2), endY: expect.closeTo(3.2, 2), mountHeightMeters: 0.4 });
      expect(onPickPoint).toHaveBeenLastCalledWith("s", 2, 2);
      expect([onPick.mock.calls.length, onMovePiece.mock.calls.length]).toEqual([0, 0]);
      // Drawn in the room as it stands; built with it once the edits rest.
      expect(builds.count).toBe(count);
      await rest(300);
      expect(builds.count).toBe(count + 1);
      expect(shown()).toBe(12);
    });

    it("draws a corner out of the middle of a leg, and raises it with ⇧ from there", async () => {
      const { onChangeStrip, onPickPoint, at, press, drag } = await open();
      const from = at(2.75, 2);
      press("pointerdown", from);
      press("pointermove", at(2.75, 1.4), { altKey: true });
      const up = at(2.75, 1.4, 1.4);
      press("pointermove", { x: at(2.75, 1.4).x, y: at(2.75, 1.4).y }, { shiftKey: true, altKey: true });
      press("pointermove", up, { shiftKey: true, altKey: true });
      press("pointerup", up, { shiftKey: true });
      const made = onChangeStrip.mock.calls[0]![0];
      expect(made.corners).toEqual([{ x: expect.closeTo(2.75, 2), y: expect.closeTo(1.4, 2) }, { x: 3.5, y: 2 }]);
      expect(made.rises).toEqual([expect.closeTo(1, 1), 0, 0]);
      expect(onPickPoint).toHaveBeenLastCalledWith("s", 1, 3);
      await rest(300);
      // Back down to the floor in one more drag, from where it now is.
      drag(at(made.corners![0]!.x, made.corners![0]!.y, 0.4 + made.rises![0]!), at(made.corners![0]!.x, made.corners![0]!.y, 0.03), { shiftKey: true });
      press("pointerup", at(made.corners![0]!.x, made.corners![0]!.y, 0.03), { shiftKey: true });
      expect(onChangeStrip.mock.calls[1]![0].rises![0]).toBeCloseTo(-0.4, 3);
    });

    it("lands level with the point beside it and on the wall, and free of both with ⌥ or snapping off", async () => {
      const { onChangeStrip, at, press, drag } = await open();
      drag(at(2, 2), at(1, 2.04));
      press("pointerup", at(1, 2.04));
      expect(onChangeStrip.mock.lastCall![0].startY).toBe(2);
      await rest(300);
      drag(at(1, 2), at(0.05, 2.6));
      press("pointerup", at(0.05, 2.6));
      expect(onChangeStrip.mock.lastCall![0].startX).toBe(0.01);
      await rest(300);
      drag(at(0.01, onChangeStrip.mock.lastCall![0].startY), at(0.5, 2.03), { altKey: true });
      press("pointerup", at(0.5, 2.03), { altKey: true });
      expect(onChangeStrip.mock.lastCall![0].startY).not.toBe(2);
    });

    // Drawn by the camera's zoom alone, a leg turned to face the camera got no square to bend it by, and one
    // turned end-on kept one that a press went through.
    it("brings a leg's square out and puts it away as the room is turned", async () => {
      const { turn } = await open();
      expect(shown()).toBe(12);
      await turn({ azimuth: Math.PI / 2, polar: 1.2 });
      expect(shown()).toBe(3 * 2 + 3);
      await turn(null);
      expect(shown()).toBe(12);
    });

    // In the first window a board is 62 px: its two ends and its middle took every press, and the strip could
    // not be carried off the shelf the one press had laid it along.
    it.each([["mouse"], ["touch"]])("is carried whole by the middle of each board of a shelf in a small window, with the %s", async (pointerType) => {
      const boards = [0.4, 0.75, 1.1, 1.45];
      const run = boards.flatMap((z, i) => (i % 2 === 0 ? [0.62, 1.58] : [1.58, 0.62]).map((x) => ({ x, y: 0.335, z })));
      const laid = { ...strip, startX: 0.62, startY: 0.335, corners: run.slice(1, -1).map(({ x, y }) => ({ x, y })), endX: run[run.length - 1]!.x, endY: 0.335, mountHeightMeters: 0.4, rises: run.slice(1).map((p) => p.z - 0.4) };
      const small = { ...config, dimensions: { widthMeters: 3.4, depthMeters: 3, heightMeters: 2.6 }, usbStrips: [laid] };
      const { onMovePiece, onChangeStrip, at, press } = await open({ config: small }, true, [900, 360]);
      expect(Math.hypot(at(1.58, 0.335).x - at(0.62, 0.335).x, at(1.58, 0.335).y - at(0.62, 0.335).y)).toBeCloseTo(62, -1);
      for (const [i, z] of boards.entries()) {
        const on = at(1.1, 0.335, z);
        press("pointerdown", on, { pointerType });
        press("pointermove", { x: on.x + 30, y: on.y }, { pointerType });
        press("pointerup", { x: on.x + 30, y: on.y }, { pointerType });
        expect(onMovePiece).toHaveBeenCalledTimes(i + 1);
      }
      expect(onChangeStrip).not.toHaveBeenCalled();
    });

    it("says by its cursor that the hollow square makes a corner, where the tape and a point are carried", async () => {
      const { at, press, canvas } = await open();
      press("pointermove", at(2.75, 2));
      expect(canvas.style.cursor).toBe("copy");
      press("pointermove", at(2.35, 2));
      expect(canvas.style.cursor).toBe("grab");
      press("pointermove", at(2, 2));
      expect(canvas.style.cursor).toBe("grab");
    });

    it("puts the strip back and frees the camera when another is picked while a square is held", async () => {
      const { onChangeStrip, onPickPoint, at, press, drag, again, orbit } = await open();
      const before = tapes();
      drag(at(3.5, 3), at(3.5, 2.5));
      expect(tapes()).not.toEqual(before);
      expect(orbit.enabled).toBe(false);
      again({ shaped: null, selectedId: null });
      expect(tapes()).toEqual(before);
      expect(orbit.enabled).toBe(true);
      press("pointermove", at(3.5, 2.4));
      press("pointerup", at(3.5, 2.4));
      expect(tapes()).toEqual(before);
      expect([onChangeStrip.mock.calls.length, onPickPoint.mock.calls.length]).toEqual([0, 0]);
    });

    it("lets a held square go when another writer changes the room, and writes nothing", async () => {
      const { onChangeStrip, at, press, drag, again, orbit } = await open();
      drag(at(3.5, 3), at(4.5, 3.2));
      again({ config: { ...config, usbStrips: [{ ...strip, ledCount: 60, portName: "COM7", endY: 2.8 }] } });
      press("pointermove", at(4.6, 3.2));
      press("pointerup", at(4.6, 3.2));
      await rest(300);
      expect(onChangeStrip).not.toHaveBeenCalled();
      expect(tapes().slice(0, 2)).toEqual([1.5, 0.5]);
      expect((builds.last as RoomMapConfig).usbStrips[0]).toMatchObject({ ledCount: 60, endX: 3.5, endY: 2.8 });
      expect(orbit.enabled).toBe(true);
    });

    // The room jumped as the walls were built anew to stand over a point let go at the top of a door.
    it("lets the walls rise to a point put higher than they stand", async () => {
      const { at, press, drag } = await open();
      const wall = () => Math.max(...(builds.scene!.children as Mesh[]).filter((o) => o.position.y === 0 && o.scale.y !== 1).map((o) => o.scale.y));
      const stood = wall();
      drag(at(3.5, 3), at(3.5, 0.01), { altKey: true });
      press("pointerup", at(3.5, 0.01), { altKey: true });
      await rest(400);
      drag(at(3.5, 0, 0.4), at(3.5, 0, 2.02), { shiftKey: true, altKey: true });
      press("pointerup", at(3.5, 0, 2.02), { shiftKey: true, altKey: true });
      const count = builds.count;
      while (builds.count === count) await rest(10);
      expect(wall()).toBeCloseTo(stood, 1);
      await rest(600);
      expect(wall()).toBeCloseTo(2.12, 1);
    });

    it("puts the strip back on Esc, and where a drag comes back to its place", async () => {
      const { onChangeStrip, onPickPoint, at, press, drag } = await open();
      const before = tapes();
      drag(at(3.5, 3), at(3.5, 2.5));
      expect(tapes()).not.toEqual(before);
      act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })));
      expect(tapes()).toEqual(before);
      press("pointerup", at(4.5, 3.2));
      drag(at(3.5, 3), at(3.5, 2.5));
      press("pointermove", at(3.5, 3));
      press("pointerup", at(3.5, 3));
      expect(tapes()).toEqual(before);
      expect(onChangeStrip).not.toHaveBeenCalled();
      expect(onPickPoint).not.toHaveBeenCalled();
    });

    it("puts the strip back where the map keeps it as it was", async () => {
      const { onChangeStrip, at, press, drag } = await open({}, false);
      const before = tapes();
      drag(at(3.5, 3), at(3.5, 2.5));
      const held = tapes();
      press("pointerup", at(3.5, 2.5));
      expect(onChangeStrip).toHaveBeenCalledTimes(1);
      expect(held).not.toEqual(before);
      expect(tapes()).toEqual(before);
    });

    it("picks a point with a click, and nothing with one on the middle of a leg", async () => {
      const { onPickPoint, onPick, onChangeStrip, at, press } = await open();
      press("pointerdown", at(3.5, 2));
      press("pointerup", at(3.5, 2));
      expect(onPickPoint).toHaveBeenCalledWith("s", 1, 2);
      press("pointerdown", at(2.75, 2));
      press("pointerup", at(2.75, 2));
      expect(onPickPoint).toHaveBeenCalledTimes(1);
      expect([onPick.mock.calls.length, onChangeStrip.mock.calls.length]).toEqual([0, 0]);
    });

    it("gives a finger more room than the mouse, and holds on through a second finger", async () => {
      const { onPickPoint, onPick, onChangeStrip, at, press } = await open();
      const [x, y] = [at(2, 2).x, at(2, 2).y - 20];
      press("pointerdown", { x, y });
      press("pointerup", { x, y });
      expect(onPickPoint).not.toHaveBeenCalled();
      expect(onPick).toHaveBeenCalledTimes(1);
      press("pointerdown", { x, y }, { pointerType: "touch" });
      press("pointerdown", at(4, 1), { pointerType: "touch", pointerId: 2 });
      const before = tapes();
      press("pointermove", at(4, 2), { pointerType: "touch", pointerId: 2 });
      expect(tapes()).toEqual(before);
      press("pointerup", at(4, 2), { pointerType: "touch", pointerId: 2 });
      expect(onChangeStrip).not.toHaveBeenCalled();
      press("pointermove", { x: x - 80, y }, { pointerType: "touch" });
      press("pointerup", { x: x - 80, y }, { pointerType: "touch" });
      expect(onChangeStrip).toHaveBeenCalledTimes(1);
    });

    it("carries the whole strip from its tape, its squares out of sight on the way", async () => {
      const { onMovePiece, onChangeStrip, at, press } = await open();
      press("pointerdown", at(2.4, 2));
      press("pointermove", at(2.4, 1.5));
      await rest(50);
      expect(shown()).toBe(0);
      press("pointerup", at(2.4, 1.5));
      expect(onMovePiece).toHaveBeenCalledTimes(1);
      expect(onChangeStrip).not.toHaveBeenCalled();
      await rest(50);
      expect(shown()).toBe(12);
    });

    // Come close to, as a lamp is, the top of the door it was to go round was off the picture.
    it("leaves the camera where it is as the strip is picked to be shaped", async () => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 800));
      const view = (selectedId: string | null, onMovePiece?: () => boolean) => <RoomView3D config={config} label="Room" selectedId={selectedId} onMovePiece={onMovePiece} onFail={() => {}} />;
      const { rerender } = render(view(null, () => true));
      await rest(200);
      rerender(view("usb-s", () => true));
      await rest(1000);
      expect(gl.orbits[0]!.object.zoom).toBe(1);
      // In View, where it is only looked at, the camera comes to it.
      rerender(view(null));
      rerender(view("usb-s"));
      await rest(1000);
      expect(gl.orbits[0]!.object.zoom).toBeCloseTo(1.55);
    });

    it("draws nothing while nothing moves, and one frame as the pointer comes onto a square", async () => {
      const { at, press } = await open();
      const render = gl.renderers[0]!.render;
      const drawn = render.mock.calls.length;
      await rest(2000);
      expect(render.mock.calls.length).toBe(drawn);
      press("pointermove", at(2, 2));
      press("pointermove", { x: at(2, 2).x + 1, y: at(2, 2).y });
      await rest(500);
      // The room, then the squares over it.
      expect(render.mock.calls.length).toBe(drawn + 2);
    });
  });

  describe("View, which carries nothing", () => {
    // A room size no other test opens. A Play bar, so there is a throw to draw.
    const dims = { widthMeters: 5.6, depthMeters: 3.6, heightMeters: 2.5 };
    const bar = { channelIndex: 0, ...planMetresToHue(3, 2.5, 5.6, 3.6), z: (0.5 / 2.5) * 2 - 1, zOrigin: "bridge" as const, fixture: "playBar" as const };
    const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: dims, tvAnchor: undefined, hueChannels: [bar] };
    const off = { level: 0, ambient: 0, strip: 0, daylight: 0.35, brightness: 0, lamp: 0xffffff, sky: { top: 0, mid: 0 } };
    const view = (edit: boolean, mood?: typeof off) => (
      <RoomView3D config={config} label="Room" mood={mood} selectedId={hueChannelObjectId(0)} onPick={() => {}} onFail={() => {}} {...(edit ? { onMovePiece: () => true } : {})} />
    );

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });
    const pass = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    const reopen = (edit: boolean) => {
      __closeParkedRoomViewForTests();
      gl.orbits = [];
      gl.renderers = [];
      return open(edit);
    };

    const open = async (edit: boolean) => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
      const rendered = render(view(edit));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      return rendered;
    };
    const point = (type: string, x: number, y: number) => {
      const camera = gl.orbits[0]!.object as unknown as Camera;
      camera.updateMatrixWorld();
      const p = new Vector3(x - 2.8, 0.5, y - 1.8).project(camera);
      gl.renderers[0]!.domElement.dispatchEvent(
        new PointerEvent(type, { clientX: ((p.x + 1) / 2) * 400, clientY: ((1 - p.y) / 2) * 400, button: 0, pointerId: 1, bubbles: true }),
      );
    };
    /** The cursor over the selected light, then whether dragging it added a carry's frame. */
    const dragLight = () => {
      const canvas = gl.renderers[0]!.domElement;
      const lines = () => builds.scene!.getObjectsByProperty("type", "LineSegments").length;
      point("pointermove", 3, 2.5);
      const cursor = canvas.style.cursor;
      const before = lines();
      point("pointerdown", 3, 2.5);
      point("pointermove", 2, 1.5);
      const carried = lines() > before;
      point("pointercancel", 2, 1.5);
      return { cursor, carried };
    };
    const throwMaterials = () => {
      const found: Material[] = [];
      builds.scene!.traverseVisible((node) => {
        const material = (node as Mesh).material;
        if (material && !Array.isArray(material) && material.customProgramCacheKey() === "lm-beam") found.push(material);
      });
      return found;
    };
    const throwStrength = () => Math.max(0, ...throwMaterials().map((m) => m.opacity));
    /** Edit's strength for a light at full. */
    const fullStrength = async () => {
      const edit = await open(true);
      const full = throwStrength();
      edit.unmount();
      return full;
    };

    it("does not pick the selected light up, so a drag on it turns the room", async () => {
      await open(false);
      expect(dragLight()).toEqual({ cursor: "", carried: false });
    });

    it("draws the throws faintly, at its share of Edit's strength", async () => {
      const full = await fullStrength();
      expect(full).toBeGreaterThan(0);
      await reopen(false);
      expect(throwStrength()).toBeCloseTo(full * VIEW_THROW_SHARE);
    });

    it("shows none for a light that is off, where Edit keeps a pointer", async () => {
      const looking = await open(false);
      looking.rerender(view(false, off));
      await pass(1500);
      expect(throwStrength()).toBe(0);
      looking.rerender(view(true, off));
      looking.unmount();
      render(view(true, off));
      await pass(1500);
      expect(throwStrength()).toBeGreaterThan(0);
    });

    it("holds nothing when it adopts Edit's parked view, and eases the throws down and up with the switch", async () => {
      const edit = await open(true);
      const full = throwStrength();
      const materials = throwMaterials();
      expect(dragLight()).toEqual({ cursor: "grab", carried: true });
      point("pointermove", 3, 2.5);
      await pass(1500);
      edit.unmount();
      builds.count = 0;

      const looking = render(view(false));
      expect(gl.renderers).toHaveLength(1);
      expect(gl.renderers[0]!.domElement.style.cursor).toBe("");
      expect(throwStrength()).toBeCloseTo(full);
      await pass(450);
      expect(throwStrength()).toBeLessThan(full * 0.95);
      expect(throwStrength()).toBeGreaterThan(full * VIEW_THROW_SHARE * 1.05);
      await pass(1000);
      expect(throwStrength()).toBeCloseTo(full * VIEW_THROW_SHARE);
      expect(dragLight()).toEqual({ cursor: "", carried: false });
      looking.unmount();

      render(view(true));
      await pass(1500);
      expect(gl.renderers).toHaveLength(1);
      expect(throwStrength()).toBeCloseTo(full);
      expect(throwMaterials()).toEqual(materials);
      expect(builds.count).toBe(0);
      expect(dragLight()).toEqual({ cursor: "grab", carried: true });
    });

    it("jumps to the other face's strength under reduced motion", async () => {
      vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
      const edit = await open(true);
      const full = throwStrength();
      edit.unmount();
      render(view(false));
      expect(throwStrength()).toBeCloseTo(full * VIEW_THROW_SHARE);
    });
  });

  describe("a carried light", () => {
    // A bulb on the floor 5 cm up, and a desk it is carried onto.
    const desk = { id: "desk", type: "table" as const, variant: "desk" as const, x: 1, y: 1, width: 1.2, height: 0.6 };
    const dims = { widthMeters: 5.5, depthMeters: 3.5, heightMeters: 2.5 };
    const bulb = { channelIndex: 0, ...planMetresToHue(3, 2.5, 5.5, 3.5), z: (0.05 / 2.5) * 2 - 1, zOrigin: "bridge" as const };
    const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: dims, furniture: [desk], tvAnchor: undefined, hueChannels: [bulb] };

    afterEach(() => vi.restoreAllMocks());

    const open = async () => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
      render(<RoomView3D config={config} label="Room" selectedId={hueChannelObjectId(0)} onPick={() => {}} onMovePiece={() => true} onFail={() => {}} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      const canvas = gl.renderers[0]?.domElement as HTMLCanvasElement;
      const camera = gl.orbits[0]!.object as unknown as Camera;
      const scene = builds.scene!;
      const lit = scene.getObjectsByProperty("type", "LineSegments").length;
      const at = (x: number, y: number) => {
        camera.updateMatrixWorld();
        const p = new Vector3(x - 2.75, 0.05, y - 1.75).project(camera);
        return { clientX: ((p.x + 1) / 2) * 400, clientY: ((1 - p.y) / 2) * 400, button: 0, pointerId: 1, bubbles: true };
      };
      canvas.dispatchEvent(new PointerEvent("pointerdown", at(3, 2.5)));
      canvas.dispatchEvent(new PointerEvent("pointermove", at(2.5, 2)));
      const ghost = scene.getObjectsByProperty("type", "LineSegments")[lit]!;
      return { canvas, scene, at, ghost, floorY: ghost.position.y };
    };

    it("stands where the landing will put it on the desk it is carried over, and is named standing there", async () => {
      const { canvas, scene, at, ghost, floorY } = await open();
      canvas.dispatchEvent(new PointerEvent("pointermove", at(1.6, 1.3)));
      const landed = landCarried(config, hueChannelObjectId(0), 1.6, 1.3, 0, { hueAreaId: null })!.hueChannels![0]!;
      expect(ghost.position.y - floorY).toBeCloseTo(lightHeightMetres(landed, config) - 0.05);
      expect(scene.getObjectByName("snap-guides")?.visible).toBe(true);
      canvas.dispatchEvent(new PointerEvent("pointermove", at(2.5, 2)));
      expect(ghost.position.y).toBeCloseTo(floorY);
    });

    // The desk's lift was added after the ceiling stop, so a light raised off it went through the ceiling.
    it("stops at the ceiling when ⇧ lifts it off a desk", async () => {
      const { canvas, at, ghost } = await open();
      canvas.dispatchEvent(new PointerEvent("pointermove", at(1.6, 1.3)));
      const { clientX, clientY } = at(1.6, 1.3);
      for (const up of [40, 400, 2000]) canvas.dispatchEvent(new PointerEvent("pointermove", { ...at(1.6, 1.3), clientX, clientY: clientY - up, shiftKey: true }));
      expect(ghost.position.y).toBeLessThanOrEqual(2.5);
      expect(ghost.position.y).toBeGreaterThan(2);
    });

    it("holds a carried speaker at the height it will stand at, on the desk and off it again", async () => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
      const speaker = { id: "sp", type: "other" as const, variant: "speaker" as const, x: 3, y: 2.5, width: 0.17, height: 0.2 };
      const room: RoomMapConfig = { ...config, hueChannels: [], furniture: [desk, speaker] };
      render(<RoomView3D config={room} label="Room" selectedId={furnitureObjectId("sp")} onPick={() => {}} onMovePiece={() => true} onFail={() => {}} />);
      await act(async () => {
        await vi.dynamicImportSettled();
        await vi.advanceTimersByTimeAsync(400);
      });
      const canvas = gl.renderers[0]?.domElement as HTMLCanvasElement;
      const scene = builds.scene!;
      const camera = gl.orbits[0]!.object as unknown as Camera;
      const lines = scene.getObjectsByProperty("type", "LineSegments").length;
      const at = (x: number, y: number) => {
        camera.updateMatrixWorld();
        const p = new Vector3(x - 2.75, 0, y - 1.75).project(camera);
        return { clientX: ((p.x + 1) / 2) * 400, clientY: ((1 - p.y) / 2) * 400, button: 0, pointerId: 1, bubbles: true, altKey: true };
      };
      canvas.dispatchEvent(new PointerEvent("pointerdown", at(3.085, 2.6)));
      canvas.dispatchEvent(new PointerEvent("pointermove", at(1.6, 1.3)));
      const ghost = scene.getObjectsByProperty("type", "LineSegments")[lines]!;
      const held = () => scene.children[scene.children.length - 1]!.children[0]!.position.y;
      expect(ghost.position.y).toBeCloseTo(0.755 + 0.135);
      expect(held()).toBeCloseTo(0.755);
      canvas.dispatchEvent(new PointerEvent("pointermove", at(3, 2.5)));
      expect(ghost.position.y).toBeCloseTo(0.135);
      expect(held()).toBeCloseTo(0);
    });

    it("shows the picture a carried door goes over where it would hang, and puts it back past it and on Esc", async () => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
      const moved = vi.fn<MovePiece>(() => true);
      const structures = [
        { id: "d", kind: "door" as const, x: 1, y: 0, width: 0.8, heightMeters: 2, hinge: "left" as const, swing: "in" as const },
        { id: "p", kind: "picture" as const, x: 3, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 },
      ];
      render(<RoomView3D config={{ ...config, hueChannels: [], furniture: [], structures }} label="Room" selectedId="door-d" onPick={() => {}} onMovePiece={moved} onFail={() => {}} />);
      await act(async () => {
        await vi.dynamicImportSettled();
        await vi.advanceTimersByTimeAsync(400);
      });
      const canvas = gl.renderers[0]?.domElement as HTMLCanvasElement;
      const camera = gl.orbits[0]!.object as unknown as Camera;
      const at = (x: number, y: number) => {
        camera.updateMatrixWorld();
        const p = new Vector3(x - 2.75, 1, y - 1.75).project(camera);
        return { clientX: ((p.x + 1) / 2) * 400, clientY: ((1 - p.y) / 2) * 400, button: 0, pointerId: 1, bubbles: true };
      };
      const go = (type: string, x: number) => act(() => void canvas.dispatchEvent(new PointerEvent(type, at(x, 0.03))));
      // What is in the hand stands in groups of its own in the scene, each at its piece's middle.
      const inHand = () => builds.scene!.children.filter((child) => child.children.length === 1 && child.children[0]!.children.length === 1).map((child) => Math.round((child.position.x + 2.75) * 100) / 100);
      go("pointerdown", 1);
      go("pointermove", 2.7);
      expect(inHand()).toEqual([expect.closeTo(2.7, 1), expect.closeTo(3.58, 1)]);
      go("pointermove", 4.6);
      expect(inHand()).toEqual([expect.closeTo(4.6, 1), 3]);
      act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })));
      expect(inHand()).toEqual([]);
      expect(moved).not.toHaveBeenCalled();
      go("pointerup", 4.6);
      go("pointerdown", 1);
      go("pointermove", 2.7);
      go("pointerup", 2.7);
      expect(moved.mock.calls[0]![6]!.get("p")).toEqual({ x: expect.closeTo(3.58, 1), y: 0 });
    });

    it("slides a carried picture along the walls and turns it onto the next one", async () => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
      const moved = vi.fn<(id: string, x: number, z: number, turn: number) => boolean>(() => true);
      const structures = [{ id: "p", kind: "picture" as const, x: 2, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 }];
      render(<RoomView3D config={{ ...config, hueChannels: [], furniture: [], structures }} label="Room" selectedId="picture-p" onPick={() => {}} onMovePiece={moved} onFail={() => {}} />);
      await act(async () => {
        await vi.dynamicImportSettled();
        await vi.advanceTimersByTimeAsync(400);
      });
      const canvas = gl.renderers[0]?.domElement as HTMLCanvasElement;
      const camera = gl.orbits[0]!.object as unknown as Camera;
      const at = (x: number, y: number) => {
        camera.updateMatrixWorld();
        const p = new Vector3(x - 2.75, 1.5, y - 1.75).project(camera);
        return { clientX: ((p.x + 1) / 2) * 400, clientY: ((1 - p.y) / 2) * 400, button: 0, pointerId: 1, bubbles: true };
      };
      act(() => {
        canvas.dispatchEvent(new PointerEvent("pointerdown", at(2, 0.014)));
        canvas.dispatchEvent(new PointerEvent("pointermove", at(0.3, 2)));
        canvas.dispatchEvent(new PointerEvent("pointerup", at(0.3, 2)));
      });
      const [id, x, z, turn] = moved.mock.calls[0]!;
      expect(id).toBe("picture-p");
      expect(x).toBeCloseTo(-2.75, 1);
      expect(z).toBeCloseTo(2 - 1.75, 1);
      // From facing down the plan to facing right.
      expect(((turn % 360) + 360) % 360).toBeCloseTo(270);
    });

    // Gripped under its middle, it was held on the level of that, a step in front of its wall.
    it.each([["by its lower corner", undefined, 1.1, 1.05], ["by its cloth, under the glass", "closed" as const, 1.1, 0.3]])("takes a window %s to the wall under the hand", async (_how, curtains, x0, up) => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
      const moved = vi.fn<(id: string, x: number, z: number) => boolean>(() => true);
      const structures = [
        { id: "w", kind: "window" as const, x: 1.5, y: 0, width: 1, sillMeters: 0.9, heightMeters: 1.2, ...(curtains && { curtains }) },
        // Its rod is cut short on the door's side, so the cloth's middle is not the window's.
        { id: "d", kind: "door" as const, x: 2.55, y: 0, width: 0.9, heightMeters: 2, hinge: "left" as const, swing: "in" as const },
      ];
      render(<RoomView3D config={{ ...config, hueChannels: [], furniture: [], structures }} label="Room" selectedId="window-w" onPick={() => {}} onMovePiece={moved} onFail={() => {}} />);
      await act(async () => {
        await vi.dynamicImportSettled();
        await vi.advanceTimersByTimeAsync(400);
      });
      const canvas = gl.renderers[0]?.domElement as HTMLCanvasElement;
      const camera = gl.orbits[0]!.object as unknown as Camera;
      const at = (x: number, y: number) => {
        camera.updateMatrixWorld();
        const p = new Vector3(x - 2.75, up, y - 1.75).project(camera);
        return { clientX: ((p.x + 1) / 2) * 400, clientY: ((1 - p.y) / 2) * 400, button: 0, pointerId: 1, bubbles: true };
      };
      const out = curtains ? 0.12 : 0.06;
      const carry = (from: [number, number], to: [number, number]) => {
        act(() => {
          canvas.dispatchEvent(new PointerEvent("pointerdown", at(...from)));
          canvas.dispatchEvent(new PointerEvent("pointermove", at(...to)));
          canvas.dispatchEvent(new PointerEvent("pointerup", at(...to)));
        });
        const [, x, z] = moved.mock.lastCall!;
        moved.mockReturnValue(false);
        return [x + 2.75, z + 1.75];
      };
      expect(carry([x0, out], [x0 - 0.3, out])).toEqual([expect.closeTo(1.2, 2), expect.closeTo(0, 0)]);
      expect(carry([x0, out], [out, 0.7])).toEqual([expect.closeTo(0, 0), expect.closeTo(0.5, 2)]);
      expect(carry([x0, out], [out, 1.6])).toEqual([expect.closeTo(0, 0), expect.closeTo(1.2, 2)]);
    });

    it.each([
      { id: "w", kind: "window" as const, x: 1.5, y: 0, width: 1, sillMeters: 0.9, heightMeters: 1.2 },
      { id: "w", kind: "door" as const, x: 1.5, y: 0, width: 1, heightMeters: 2, hinge: "left" as const, swing: "in" as const },
    ])("holds a carried $kind off the next opening, and back at its own place where a wall has no room for it", async (carried) => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
      const moved = vi.fn<(id: string, x: number, z: number, turn: number, riders: readonly string[], raised?: object) => boolean>(() => true);
      const window_ = { id: "w", kind: "window" as const, x: 1.5, y: 0, width: 1, sillMeters: 0.9, heightMeters: 1.2 };
      const structures = [carried, { ...window_, id: "o", x: 4 }, { ...window_, id: "full", x: 0, y: 1.75, width: 2 }];
      render(<RoomView3D config={{ ...config, hueChannels: [], furniture: [], structures }} label="Room" selectedId={`${carried.kind}-w`} onPick={() => {}} onMovePiece={moved} onFail={() => {}} />);
      await act(async () => void (await vi.advanceTimersByTimeAsync(400)));
      const canvas = gl.renderers[0]?.domElement as HTMLCanvasElement;
      const camera = gl.orbits[0]!.object as unknown as Camera;
      const at = (x: number, y: number) => {
        camera.updateMatrixWorld();
        const p = new Vector3(x - 2.75, 1.5, y - 1.75).project(camera);
        return { clientX: ((p.x + 1) / 2) * 400, clientY: ((1 - p.y) / 2) * 400, button: 0, pointerId: 1, bubbles: true };
      };
      const carry = (x: number, y: number, shiftKey = false) => {
        act(() => {
          canvas.dispatchEvent(new PointerEvent("pointerdown", at(1.5, 0.03)));
          canvas.dispatchEvent(new PointerEvent("pointermove", { ...at(x, y), shiftKey }));
          canvas.dispatchEvent(new PointerEvent("pointerup", { ...at(x, y), shiftKey }));
        });
        return moved.mock.lastCall!;
      };
      // Its height is its card's, so ⇧ slides it as well.
      for (const shiftKey of [false, true]) {
        const [id, x, z, , , raised] = carry(3.4, 0.3, shiftKey);
        expect(id).toBe(`${carried.kind}-w`);
        expect(x).toBeCloseTo(2.9 - 2.75, 1);
        expect(z).toBeCloseTo(-1.75, 1);
        expect(raised).toBeUndefined();
        moved.mockReturnValue(false);
      }
      const [, x, z] = carry(0.1, 1.75);
      expect(x).toBeCloseTo(1.5 - 2.75, 1);
      expect(z).toBeCloseTo(-1.75, 1);
    });
  });
});

