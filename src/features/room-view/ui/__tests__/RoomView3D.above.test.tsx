/** The room from straight above: locked, calm, a second view over the full one, everything carried at once. */
import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { type BoxGeometry, type Camera, type Mesh, type MeshBasicMaterial, type Object3D, Vector3 } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { turnedBy } from "@/features/room-map/model/carryLanding";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";

import type { AboveFrame, AboveGrab, AboveGround } from "../aboveView";
import { editTools } from "../editTools";
import View, { __closeParkedRoomViewForTests, type CameraCommand, type RoomDropTarget, type RoomView3DProps } from "../RoomView3D";

/** As the editor has it. */
const RoomView3D = (props: Parameters<typeof View>[0]) => <View tools={editTools} {...props} />;

const gl = vi.hoisted(() => ({
  orbits: [] as Array<{ object: { zoom: number }; target: { x: number; y: number; z: number }; enableRotate: boolean; enabled: boolean }>,
  renderers: [] as Array<{ domElement: HTMLCanvasElement; dispose: ReturnType<typeof vi.fn>; shadowMap: { enabled: boolean }; toneMappingExposure: number }>,
  most: Number.POSITIVE_INFINITY,
}));
vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>();
  class FakeRenderer {
    domElement = document.createElement("canvas");
    shadowMap = { enabled: false, type: 0, autoUpdate: true, needsUpdate: false };
    toneMappingExposure = 1;
    render = vi.fn<() => void>();
    dispose = vi.fn<() => void>();
    forceContextLoss = vi.fn<() => void>();
    setPixelRatio = vi.fn<() => void>();
    setClearColor = vi.fn<() => void>();
    setSize = vi.fn<() => void>();
    getContext = vi.fn<() => void>();
    /** The programs of the first room; a later one is drawn with the same and waits for none. */
    made = false;
    compileAsync = vi.fn<() => Promise<void>>(async () => {
      if (!this.made) await new Promise<void>((resolve) => setTimeout(resolve, 50));
      this.made = true;
    });
    constructor() {
      if (gl.renderers.length >= gl.most) throw new Error("no second context");
      gl.renderers.push(this as never);
    }
  }
  return { ...actual, WebGLRenderer: FakeRenderer };
});
vi.mock("three/addons/controls/OrbitControls.js", async () => {
  const { Vector3 } = await import("three");
  return {
    OrbitControls: class {
      target = new Vector3();
      enabled = true;
      constructor(public object: unknown) {
        gl.orbits.push(this as never);
      }
      update = () => false;
      addEventListener = vi.fn<() => void>();
      dispose = vi.fn<() => void>();
    },
  };
});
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
const builds = vi.hoisted(() => ({ scene: null as Object3D | null, calm: [] as (boolean | undefined)[] }));
vi.mock("../roomScene", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../roomScene")>();
  return {
    ...actual,
    buildRoomScene: (...args: Parameters<typeof actual.buildRoomScene>) => {
      builds.calm.push(args[1].calm);
      const built = actual.buildRoomScene(...args);
      builds.scene = built.scene;
      return built;
    },
    roomSteps: function* (...args: Parameters<typeof actual.roomSteps>) {
      builds.calm.push(args[1].calm);
      const built = yield* actual.roomSteps(...args);
      builds.scene = built.scene;
      return built;
    },
  };
});

const SIZE = { w: 800, h: 600 };
const SOFA = { id: "sofa", type: "sofa" as const, x: 2, y: 1.6, width: 1.6, height: 0.8 };
const LAMP = { channelIndex: 0, x: 0.6, y: 0.4, z: 0, zOrigin: "user" as const };
const room: RoomMapConfig = {
  ...DEFAULT_ROOM_MAP,
  dimensions: { widthMeters: 6, depthMeters: 4, heightMeters: 2.6 },
  tvAnchor: undefined,
  furniture: [SOFA],
  hueChannels: [LAMP],
};

let realResizeObserver: typeof globalThis.ResizeObserver;
const frames: (AboveFrame | null)[] = [];
const last = () => frames[frames.length - 1] ?? null;
const wait = (ms = 1500) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

type Props = Partial<RoomView3DProps>;
async function open(first: Props = {}) {
  let set: (props: Props) => void = () => {};
  const Owner = () => {
    const [props, setProps] = useState<Props>(first);
    set = (next) => setProps((was) => ({ ...was, ...next }));
    return <RoomView3D config={room} label="Room" onFail={() => {}} onFrame={(f) => frames.push(f)} onMovePiece={() => true} {...props} />;
  };
  const view = render(<Owner />);
  // A room with a desk, a picture or curtains is drawn once the chunk with their models is read.
  await act(() => vi.dynamicImportSettled());
  await wait(200);
  return { ...view, set: async (next: Props, ms?: number) => (act(() => set(next)), wait(ms)) };
}
const canvases = (container: HTMLElement) => [...container.querySelectorAll("canvas")];
const orbit = () => gl.orbits[gl.orbits.length - 1]!;
/** A plan point on the page, by the view's own report. */
const at = (x: number, y: number) => ({ clientX: last()!.x + x * last()!.pxPerMetre, clientY: last()!.y + y * last()!.pxPerMetre });
const send = (type: string, p: { clientX: number; clientY: number }, init: PointerEventInit = {}) => {
  const canvas = gl.renderers[gl.renderers.length - 1]!.domElement;
  act(() => void canvas.dispatchEvent(new PointerEvent(type, { ...p, button: 0, pointerId: 1, bubbles: true, ...init })));
};

beforeEach(() => {
  vi.useFakeTimers();
  gl.orbits = [];
  gl.renderers = [];
  gl.most = Number.POSITIVE_INFINITY;
  frames.length = 0;
  builds.calm = [];
  realResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  } as unknown as typeof globalThis.ResizeObserver;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, SIZE.w, SIZE.h));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(SIZE.w);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(SIZE.h);
});
afterEach(() => {
  cleanup();
  __closeParkedRoomViewForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  globalThis.ResizeObserver = realResizeObserver;
  delete document.documentElement.dataset.reducedMotion;
});

describe("RoomView3D from straight above — the way there and back", () => {
  it("turns the full room up, then opens a calm one over it, and keeps one canvas", async () => {
    const { container, set } = await open();
    expect(builds.calm).toEqual([false]);
    await set({ above: true }, 100);
    // On its way: nothing is drawn over a room still turning, and no second view stops it.
    expect(gl.renderers).toHaveLength(1);
    expect(last()).toBeNull();
    await wait();
    expect(builds.calm).toEqual([false, true]);
    const [full, calm] = gl.renderers;
    expect(canvases(container)).toEqual([calm!.domElement]);
    expect([full!.shadowMap.enabled, calm!.shadowMap.enabled]).toEqual([true, false]);
    expect(full!.dispose).not.toHaveBeenCalled();
    expect(last()).not.toBeNull();
  });

  it("goes back to the full room it left, not to one opened anew, and to where 3D looked from", async () => {
    const { container, set } = await open();
    const seen = (gl.orbits[0]!.object as unknown as Camera).position.clone();
    await set({ above: true });
    await set({ above: false });
    expect(gl.renderers).toHaveLength(2);
    expect(canvases(container)).toEqual([gl.renderers[0]!.domElement]);
    expect((gl.orbits[0]!.object as unknown as Camera).position.distanceTo(seen)).toBeLessThan(1e-3);
    expect(last()).toBeNull();
  });

  it("ends on the one asked for last, however fast the key is pressed", async () => {
    const { container, set } = await open();
    for (const above of [true, false, true, false, true]) await set({ above }, 90);
    await wait(3000);
    expect(canvases(container)).toHaveLength(1);
    expect(last()).not.toBeNull();
    await set({ above: false }, 3000);
    expect(canvases(container)).toEqual([gl.renderers[0]!.domElement]);
    expect(last()).toBeNull();
  });

  // Pressed on in mid-turn, the way back was read off a camera half way down, and ended nearer the top each time.
  describe("asked for again before it is there", () => {
    const camera = () => gl.orbits[0]!.object as unknown as Camera;
    it.each([[2, 100], [4, 100], [6, 150]])("comes back to the corner after %s presses, one every %s ms", async (presses, gap) => {
      const { set } = await open();
      const seen = camera().position.clone();
      for (let i = 0; i < presses; i++) await set({ above: i % 2 === 0 }, gap);
      await wait(3000);
      expect(camera().position.distanceTo(seen)).toBeLessThan(1e-3);
    });

    it("comes back to where a turn of the room under way was going", async () => {
      const { set } = await open();
      await set({ cameraCommand: { kind: "right", seq: 1 } }, 1000);
      const [there, zoom] = [camera().position.clone(), gl.orbits[0]!.object.zoom];
      await set({ cameraCommand: { kind: "reset", seq: 2 } }, 1000);
      await set({ cameraCommand: { kind: "right", seq: 3 } }, 30);
      await set({ above: true });
      await set({ above: false }, 3000);
      expect(camera().position.distanceTo(there)).toBeLessThan(1e-3);
      expect(gl.orbits[0]!.object.zoom).toBeCloseTo(zoom);
    });

    it.each([["up", [[true, 100]]], ["down", [[true, 1500], [false, 400]]]] as const)("stands at the corner for the next face too, taken away on its way %s", async (_, turns) => {
      const first = await open();
      const seen = camera().position.clone();
      for (const [above, ms] of turns) await first.set({ above }, ms);
      first.unmount();
      const view = await open();
      await wait(100);
      view.unmount();
      await open();
      await wait(3000);
      expect(camera().position.distanceTo(seen)).toBeLessThan(1e-3);
    });
  });

  it("frees both once it is closed for good", async () => {
    const { set, unmount } = await open();
    await set({ above: true });
    unmount();
    await wait(20_000);
    for (const { dispose } of gl.renderers) expect(dispose).toHaveBeenCalledOnce();
  });

  it("draws the calm room itself where no second context is to be had", async () => {
    gl.most = 1;
    const { container, set } = await open();
    await set({ above: true });
    expect(builds.calm).toEqual([false, true]);
    expect(canvases(container)).toEqual([gl.renderers[0]!.domElement]);
    expect(last()).not.toBeNull();
    await set({ above: false });
    expect(builds.calm[builds.calm.length - 1]).toBe(false);
    expect(last()).toBeNull();
  });

  // 3D was marked as chosen over a room still seen from above, and choosing it again did nothing.
  it("goes down by itself, and up again, where it opened from above and no second context is to be had", async () => {
    gl.most = 1;
    const { container, set } = await open({ above: true });
    expect(last()).not.toBeNull();
    for (const above of [false, true, false]) {
      await set({ above });
      expect(builds.calm[builds.calm.length - 1]).toBe(above);
      expect(last() !== null).toBe(above);
    }
    expect(orbit().enableRotate).toBe(true);
    expect(canvases(container)).toEqual([gl.renderers[0]!.domElement]);
  });

  // View and Edit are two mounts: the one left behind held the only context, and the next could not be drawn.
  it.each([[true, false], [false, true]])("is opened as the other face left it where no second context is to be had, above: %s then %s", async (before, after) => {
    gl.most = 1;
    const onFail = vi.fn<(error: unknown) => void>();
    (await open({ above: before, onFail })).unmount();
    frames.length = 0;
    const { container } = await open({ above: after, onFail });
    await wait();
    expect(onFail).not.toHaveBeenCalled();
    expect(canvases(container)).toEqual([gl.renderers[0]!.domElement]);
    expect(builds.calm[builds.calm.length - 1]).toBe(after);
    expect(last() !== null).toBe(after);
  });

  it("is there at once with less motion asked for", async () => {
    document.documentElement.dataset.reducedMotion = "";
    const { set } = await open();
    await set({ above: true }, 120);
    expect(last()).not.toBeNull();
  });
});

describe("RoomView3D from straight above — the camera", () => {
  it("looks straight down with the TV wall at the top, the whole room between what floats over it", async () => {
    await open({ above: true, topInset: 48, bottomInset: 88 });
    const camera = orbit().object as unknown as Camera;
    camera.updateMatrixWorld();
    const on = (x: number, y: number, h: number) => new Vector3(x - 3, h, y - 2).project(camera);
    expect(on(3, 0, 0).y).toBeGreaterThan(on(3, 4, 0).y);
    expect(on(0, 2, 0).x).toBeLessThan(on(6, 2, 0).x);
    // A light at the ceiling and the floor under it are one spot.
    expect(on(1, 1, 2.6).x).toBeCloseTo(on(1, 1, 0).x, 4);
    expect(on(1, 1, 2.6).y).toBeCloseTo(on(1, 1, 0).y, 4);
    const { x, y, pxPerMetre } = last()!;
    expect(y).toBeGreaterThan(48 + 20);
    expect(y + 4 * pxPerMetre).toBeLessThan(SIZE.h - 88 - 20);
    expect(x + 3 * pxPerMetre).toBeCloseTo(SIZE.w / 2, 0);
    expect(orbit().enableRotate).toBe(false);
  });

  it("stays where it is when a light is picked, where 3D travels to it", async () => {
    const { set } = await open({ above: true });
    const before = last();
    await set({ selectedId: "hue-0" });
    expect(last()).toEqual(before);
  });

  it("keeps its own zoom through a visit to 3D", async () => {
    const { set } = await open({ above: true });
    const press = (kind: CameraCommand["kind"], seq: number) => set({ cameraCommand: { kind, seq } });
    const whole = last()!.pxPerMetre;
    await press("in", 1);
    await press("right", 2);
    const near = last()!;
    expect(near.pxPerMetre).toBeCloseTo(whole * 1.25, 3);
    await set({ above: false });
    await set({ above: true });
    expect(last()!.pxPerMetre).toBeCloseTo(near.pxPerMetre, 3);
    await press("reset", 3);
    expect(last()!.pxPerMetre).toBeCloseTo(whole, 3);
  });

  it("moves under the arrows and under two fingers, and leaves a wheel's notch to the zoom", async () => {
    const { set } = await open({ above: true });
    const { x, y } = last()!;
    await set({ cameraCommand: { kind: "right", seq: 1 } });
    expect(last()!.x).toBeCloseTo(x - 32, 1);
    await set({ cameraCommand: { kind: "down", far: true, seq: 2 } });
    expect(last()!.y).toBeCloseTo(y - 160, 1);
    const wheel = (init: WheelEventInit) => act(() => void gl.renderers[0]!.domElement.dispatchEvent(new WheelEvent("wheel", { cancelable: true, ...init })));
    wheel({ deltaX: 12, deltaY: 7.5 });
    await wait(50);
    expect(last()!.x).toBeCloseTo(x - 44, 1);
    const moved = last();
    wheel({ deltaY: 100 });
    await wait(50);
    expect(last()).toEqual(moved);
  });
});

describe("RoomView3D from straight above — what is not a piece", () => {
  const held = () => ({ cursor: "crosshair", move: vi.fn<AboveGrab["move"]>(), drop: vi.fn<AboveGrab["drop"]>() });
  const over = (more: Partial<AboveGround> = {}): AboveGround => ({ grab: () => null, hover: () => null, click: () => false, twice: () => false, ...more });
  const asked = () => vi.fn<AboveGround["grab"]>();

  it("is asked first, then where nothing carries, and told what stands there", async () => {
    const grab = asked();
    await open({ above: true, ground: over({ grab }), canCarry: (id) => id !== "furniture-sofa" });
    send("pointerdown", at(0.4, 3.6), { shiftKey: true });
    send("pointerup", at(0.4, 3.6));
    expect(grab.mock.calls.map(([, , additive, on]) => [additive, on])).toEqual([[true, undefined], [true, null]]);
    expect(grab.mock.calls[0]![0]).toEqual({ x: expect.closeTo(0.4, 2), y: expect.closeTo(3.6, 2) });
    // A locked piece says itself; one that may go is carried and never asked about.
    send("pointerdown", at(2.8, 2));
    send("pointerup", at(2.8, 2));
    expect(grab.mock.calls[3]![3]).toBe("furniture-sofa");
  });

  it("is handed each step past the click slop, and the letting go once", async () => {
    const grab = held();
    const onPick = vi.fn<(id: string | null) => void>();
    await open({ above: true, onPick, ground: over({ grab: (_at, _ppm, _additive, on) => (on === null ? grab : null) }) });
    send("pointerdown", at(0.4, 3.6));
    send("pointermove", { clientX: at(0.4, 3.6).clientX + 3, clientY: at(0.4, 3.6).clientY });
    expect(grab.move).not.toHaveBeenCalled();
    send("pointermove", at(1.4, 3), { altKey: true });
    send("pointerup", at(1.4, 3));
    expect(grab.move).toHaveBeenCalledExactlyOnceWith({ x: expect.closeTo(1.4, 2), y: expect.closeTo(3, 2) }, true);
    expect(grab.drop).toHaveBeenCalledExactlyOnceWith(true);
    expect(onPick).not.toHaveBeenCalled();
    // Never moved, it is a click on what is there.
    send("pointerdown", at(0.4, 3.6));
    send("pointerup", at(0.4, 3.6));
    expect(grab.drop).toHaveBeenCalledOnce();
    expect(onPick).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("is put back by Esc, by the system taking the pointer and by another writer's room", async () => {
    const grab = held();
    const view = await open({ above: true, ground: over({ grab: (_at, _ppm, _additive, on) => (on === null ? grab : null) }) });
    const start = () => {
      grab.drop.mockClear();
      send("pointerdown", at(0.4, 3.6));
      send("pointermove", at(1.4, 3));
    };
    for (const end of [
      () => act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))),
      () => send("pointercancel", at(1.4, 3)),
      () => view.set({ config: { ...room, furniture: [{ ...SOFA, width: 1.2 }, { ...SOFA, id: "two", x: 0 }] } }),
    ]) {
      start();
      await end();
      expect(grab.drop).toHaveBeenCalledExactlyOnceWith(false);
      send("pointerup", at(1.4, 3));
      expect(grab.drop).toHaveBeenCalledOnce();
    }
  });

  it("lays a floor plan under the calm room alone, and builds nothing as it is moved", async () => {
    const plan = { id: "p", image: document.createElement("img"), opacity: 0.5, x: 0, y: 0, width: 6, depth: 4 };
    const dropRef = { current: null as RoomDropTarget | null };
    const laid = () => builds.scene!.children.filter((c) => c.renderOrder < 0) as Mesh[];
    const view = await open({ dropRef, floorPlans: [plan] });
    expect(laid()).toHaveLength(0);
    await view.set({ above: true });
    expect(laid()).toHaveLength(1);
    const built = builds.calm.length;
    act(() => dropRef.current!.holdPlan("p", { ...plan, x: 1 }));
    expect(laid()[0]!.position.x).toBeCloseTo(1);
    await view.set({ config: { ...room, imageLayers: [{ id: "p", path: "p", label: "p", offsetX: 80, offsetY: 0, scale: 1 }] }, floorPlans: [{ ...plan, x: 1 }] });
    expect(builds.calm).toHaveLength(built);
    // A room built anew has it still.
    await view.set({ config: { ...room, furniture: [] } });
    expect(builds.calm).toHaveLength(built + 1);
    expect(laid()[0]!.position.x).toBeCloseTo(1);
  });

  // The old room is drawn once more for the still the old model fades out of, and its plan had gone over already.
  it("keeps the floor plan in the picture as another model comes in", async () => {
    const plan = { id: "p", image: document.createElement("img"), opacity: 0.5, x: 0, y: 0, width: 6, depth: 4 };
    const view = await open({ above: true, floorPlans: [plan] });
    const withPlan: boolean[] = [];
    const old = builds.scene;
    let drewOld = false;
    (gl.renderers[gl.renderers.length - 1] as unknown as { render: { mockImplementation: (draw: (scene: Object3D) => void) => void } }).render.mockImplementation((scene) => {
      withPlan.push(scene.children.some((child) => child.renderOrder < 0));
      drewOld ||= scene === old;
    });
    await view.set({ config: { ...room, furniture: [{ ...SOFA, variant: "cornerLeft" }] } });
    expect(drewOld).toBe(true);
    expect(withPlan).not.toContain(false);
  });

  it("leaves the picture where it is on screen as a wall goes out, and fits any other new size", async () => {
    const dropRef = { current: null as RoomDropTarget | null };
    const wider = { ...room, dimensions: { ...room.dimensions, widthMeters: 7 }, furniture: [{ ...SOFA, x: 3 }] };
    const view = await open({ above: true, dropRef });
    const was = last()!;
    // The left wall a metre out: the sofa's corner stays, the room's goes a metre to the left.
    act(() => dropRef.current!.stay({ x: 1, y: 0 }));
    await view.set({ config: wider });
    expect(last()!.pxPerMetre).toBeCloseTo(was.pxPerMetre, 3);
    expect([last()!.x, last()!.y]).toEqual([expect.closeTo(was.x - was.pxPerMetre, 1), expect.closeTo(was.y, 1)]);
    // Undone, all of it is where it was.
    await view.set({ config: room });
    expect([last()!.x, last()!.y, last()!.pxPerMetre]).toEqual([was.x, was.y, was.pxPerMetre].map((n) => expect.closeTo(n, 1)));
    await view.set({ config: { ...wider, dimensions: { ...wider.dimensions, widthMeters: 9 } } });
    expect(last()!.x + 4.5 * last()!.pxPerMetre).toBeCloseTo(SIZE.w / 2, 0);
  });

  // The target went back to the room's middle with the camera left over another place.
  it("comes back from a template of another size to where it was looked at", async () => {
    const view = await open({ above: true });
    await view.set({ cameraCommand: { kind: "in", seq: 1 } });
    await view.set({ cameraCommand: { kind: "right", far: true, seq: 2 } });
    const was = last()!;
    await view.set({ config: { ...room, dimensions: { ...room.dimensions, widthMeters: 9 } }, morphKey: 1 });
    expect(last()!.x).not.toBeCloseTo(was.x, 0);
    await view.set({ config: room, morphKey: 2 });
    expect([last()!.x, last()!.y, last()!.pxPerMetre]).toEqual([was.x, was.y, was.pxPerMetre].map((n) => expect.closeTo(n, 1)));
  });

  // Fitted for the cards of a template that never came, the room was some 9 % smaller after each of them.
  it("is as large as it was after a template given up before it was on show, however often", async () => {
    const dropRef = { current: null as RoomDropTarget | null };
    const free = { bottomInset: 96, topInset: 48 };
    const view = await open({ above: true, dropRef, ...free });
    await view.set({ cameraCommand: { kind: "in", seq: 1 } });
    const was = last()!;
    for (const turn of [1, 2, 3]) {
      // Its making takes a turn of the page for each step.
      const clock = performance.now.bind(performance);
      let late = 0;
      const slow = vi.spyOn(performance, "now").mockImplementation(() => clock() + (late += 5));
      await view.set({ config: { ...room, dimensions: { ...room.dimensions, widthMeters: 9 } }, previewing: true, morphKey: turn * 2, leftInset: 400 }, 0);
      expect(dropRef.current!.giveUp()).toBe(true);
      slow.mockRestore();
      await view.set({ config: room, previewing: false, morphKey: turn * 2 + 1, leftInset: 0 });
      expect([last()!.x, last()!.y, last()!.pxPerMetre]).toEqual([was.x, was.y, was.pxPerMetre].map((n) => expect.closeTo(n, 1)));
    }
  });
});

describe("RoomView3D from straight above — the hand", () => {
  const carried = () => vi.fn<NonNullable<RoomView3DProps["onMovePiece"]>>(() => true);

  it("carries a piece nobody picked, picks it as it goes, and says how far it is", async () => {
    const onMovePiece = carried();
    const onPick = vi.fn<(id: string | null) => void>();
    await open({ above: true, onMovePiece, onPick, canCarry: () => true });
    send("pointerdown", at(2.8, 2));
    send("pointermove", at(3.3, 2.4));
    expect(onPick).toHaveBeenCalledWith("furniture-sofa");
    await wait(50);
    expect(last()!.held).toMatchObject({ ids: ["furniture-sofa"], dx: expect.closeTo(0.5, 2), dy: expect.closeTo(0.4, 2) });
    send("pointerup", at(3.3, 2.4));
    const [id, x, z] = onMovePiece.mock.calls[0]!;
    expect(id).toBe("furniture-sofa");
    expect([x, z]).toEqual([expect.closeTo(0.3, 2), expect.closeTo(0.4, 2)]);
  });

  // The one pressed stood still while the picked ones went as far as the pointer did.
  it("carries one outside the group alone, and the group by one of its own", async () => {
    const onMovePiece = carried();
    const onMoveGroup = vi.fn<NonNullable<RoomView3DProps["onMoveGroup"]>>(() => true);
    const onPick = vi.fn<(id: string | null) => void>();
    const two = { ...room, furniture: [SOFA, { ...SOFA, id: "bench", x: 0.2, y: 0.2, width: 1 }, { ...SOFA, id: "chair", x: 4.6, y: 2.8, width: 0.6 }] };
    const group = new Map([["furniture-sofa", true], ["furniture-bench", true]]);
    await open({ above: true, config: two, group, selectedId: "furniture-bench", onMovePiece, onMoveGroup, onPick, canCarry: () => true });
    const drag = async (id: string, from: [number, number], to: [number, number]) => {
      send("pointerdown", at(...from));
      send("pointermove", at(...to), { altKey: true });
      await wait(50);
      expect(last()!.held!.ids).toContain(id);
      const { ids } = last()!.held!;
      send("pointerup", at(...to), { altKey: true });
      return ids;
    };
    expect(await drag("furniture-chair", [4.9, 3.2], [4.4, 3])).toEqual(["furniture-chair"]);
    expect(onPick).toHaveBeenCalledExactlyOnceWith("furniture-chair");
    expect(onMoveGroup).not.toHaveBeenCalled();
    expect(onMovePiece).toHaveBeenCalledOnce();
    expect(onMovePiece.mock.calls[0]!.slice(0, 3)).toEqual(["furniture-chair", expect.closeTo(1.4, 2), expect.closeTo(1, 2)]);
    expect(await drag("furniture-sofa", [2.8, 2], [3, 2.2])).toHaveLength(2);
    expect(onMoveGroup).toHaveBeenCalledExactlyOnceWith(expect.closeTo(0.2, 2), expect.closeTo(0.2, 2), ["furniture-bench"]);
    expect(onMovePiece).toHaveBeenCalledOnce();
  });

  // The lines are counted from the room's middle: a metre apart in a 5 m room, at 0.5, 1.5, 2.5 …
  it("lands a side on the grid while that is out, and nowhere near it while it is not", async () => {
    for (const [gridStep, x] of [[1, 1.5], [0, 1.46]] as const) {
      const onMovePiece = carried();
      const odd = { ...room, dimensions: { ...room.dimensions, widthMeters: 5 } };
      const view = await open({ above: true, config: odd, onMovePiece, canCarry: () => true, gridStep });
      send("pointerdown", at(2.8, 2));
      send("pointermove", at(2.26, 2.33));
      send("pointerup", at(2.26, 2.33));
      expect(onMovePiece.mock.calls[0]![1]).toBeCloseTo(x + 0.8 - 2.5, 2);
      view.unmount();
      __closeParkedRoomViewForTests();
    }
  });

  it("leaves a locked one, and a click still picks", async () => {
    const onMovePiece = carried();
    const onPick = vi.fn<(id: string | null) => void>();
    await open({ above: true, onMovePiece, onPick, canCarry: () => false });
    send("pointerdown", at(2.8, 2));
    send("pointermove", at(3.3, 2.4));
    send("pointerup", at(3.3, 2.4));
    expect(onMovePiece).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
    send("pointerdown", at(2.8, 2));
    send("pointerup", at(2.8, 2));
    expect(onPick).toHaveBeenCalledWith("furniture-sofa");
  });

  it("raises nothing with ⇧, which in 3D takes a light up", async () => {
    const onMovePiece = carried();
    await open({ above: true, onMovePiece, selectedId: "hue-0", canCarry: () => true, onAim: () => ({ id: "hue-0" }) });
    send("pointerdown", at(4.8, 1.2));
    send("pointermove", at(4.4, 1.6), { shiftKey: true, altKey: true });
    send("pointerup", at(4.4, 1.6), { shiftKey: true, altKey: true });
    const [id, x, z, , , raised] = onMovePiece.mock.calls[0]!;
    expect(id).toBe("hue-0");
    expect([x, z]).toEqual([expect.closeTo(1.4, 2), expect.closeTo(-0.4, 2)]);
    expect(raised).toBeUndefined();
  });

  it("asks the marks first, and the piece under one that only waits for a press on nothing", async () => {
    const onPick = vi.fn<(id: string | null) => void>();
    const onAim = vi.fn<NonNullable<RoomView3DProps["onAim"]>>();
    await open({ above: true, onPick, onAim });
    const click = (x: number, y: number) => {
      send("pointerdown", at(x, y));
      send("pointerup", at(x, y));
      return onPick.mock.calls[onPick.mock.calls.length - 1]![0];
    };
    onAim.mockReturnValue({ id: "furniture-pc" });
    expect(click(2.8, 2)).toBe("furniture-pc");
    expect(onAim.mock.calls[0]![0]).toEqual({ x: expect.closeTo(2.8, 2), y: expect.closeTo(2, 2) });
    onAim.mockReturnValue({ id: "window-w", under: true });
    expect(click(2.8, 2)).toBe("furniture-sofa");
    expect(click(0.4, 3.6)).toBe("window-w");
    // A light is its mark alone: one hanging over the sofa took every press on it.
    onAim.mockReturnValue(null);
    expect(click(4.8, 1.2)).toBeNull();
  });

  it("leaves the floor before a window to the box until that is picked, and carries the window from there after", async () => {
    const window_ = { id: "w", kind: "window" as const, x: 2, y: 0, width: 1.2, sillMeters: 0.9, heightMeters: 1.2 };
    for (const selectedId of [null, "window-w"]) {
      const onMovePiece = carried();
      const onPick = vi.fn<(id: string | null) => void>();
      const grab = vi.fn<AboveGround["grab"]>(() => null);
      const view = await open({
        above: true, config: { ...room, structures: [window_] }, selectedId, onMovePiece, onPick, canCarry: () => true,
        onAim: () => ({ id: "window-w", under: true, floor: true }), ground: { grab, hover: () => null, click: () => false, twice: () => false },
      });
      send("pointerdown", at(1.8, 0.2));
      send("pointermove", at(2.8, 0.2));
      send("pointerup", at(2.8, 0.2));
      expect(onMovePiece).toHaveBeenCalledTimes(selectedId ? 1 : 0);
      expect(grab.mock.calls.map(([, , , on]) => on)).toEqual(selectedId ? [undefined] : [undefined, null]);
      send("pointerdown", at(1.8, 0.2));
      send("pointerup", at(1.8, 0.2));
      expect(onPick).toHaveBeenLastCalledWith("window-w");
      view.unmount();
      __closeParkedRoomViewForTests();
    }
  });

  it("takes what is on a wall to the wall under the hand, gripped by its end", async () => {
    const onMovePiece = carried();
    const window_ = { id: "w", kind: "window" as const, x: 2.5, y: 0, width: 2.4, sillMeters: 0.9, heightMeters: 1.2 };
    await open({ above: true, config: { ...room, furniture: [], structures: [window_] }, selectedId: "window-w", onMovePiece, canCarry: () => true, onAim: () => ({ id: "window-w" }) });
    send("pointerdown", at(1.4, -0.05));
    send("pointermove", at(-0.03, 0.8));
    send("pointerup", at(-0.03, 0.8));
    const [, x, z, turn] = onMovePiece.mock.calls[0]!;
    expect([x, z]).toEqual([expect.closeTo(-3, 1), expect.closeTo(1.2 - 2, 2)]);
    expect(((turn % 360) + 360) % 360).toBeCloseTo(270);
  });

  it("takes a light of several on one spot from where its mark was fanned out to", async () => {
    const onMovePiece = carried();
    await open({ above: true, onMovePiece, canCarry: () => true, onAim: () => ({ id: "hue-0", from: { x: 5, y: 1.2 } }) });
    send("pointerdown", at(5, 1.2));
    send("pointermove", at(4, 2.2), { altKey: true });
    send("pointerup", at(4, 2.2), { altKey: true });
    const [, x, z] = onMovePiece.mock.calls[0]!;
    expect([x, z]).toEqual([expect.closeTo(1, 2), expect.closeTo(0.2, 2)]);
  });

  describe("in a room that is no rectangle", () => {
    const L = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 6, y: 3 }, { x: 6, y: 4 }, { x: 0, y: 4 }];
    const ell: RoomMapConfig = {
      ...room,
      footprint: L,
      tvAnchor: { x: 0.4, y: 0.1, width: 1.2, height: 0.1, backlightStripId: null },
      usbStrips: [{ stripId: "s", startX: 0.5, startY: 1, endX: 2.5, endY: 1, ledCount: 60, mountHeightMeters: 0.5 }],
      structures: [{ id: "l", kind: "light", x: 3, y: 1.2, fixture: "ceiling" }],
      hueChannels: [{ ...LAMP, x: 0, y: 0.6 }],
    };

    // Each by its own size, with its far side or itself at the inner wall 4 m across.
    it.each([
      ["a piece", "furniture-sofa", [2.8, 2], 3.2],
      ["the screen", "tv", [1, 0.15], 3.4],
      ["a strip", "usb-s", [1.5, 1], 3],
      ["a house lamp", "decor-l", [3, 1.2], 4],
      ["a Hue light", "hue-0", [3, 0.8], 4],
    ] as const)("stops %s at an inner wall on the way, and lets it go there", async (_what, id, [x, y], stops) => {
      const onMovePiece = carried();
      await open({ above: true, config: ell, onMovePiece, canCarry: () => true, onAim: () => (id === "furniture-sofa" ? null : { id }) });
      send("pointerdown", at(x, y));
      send("pointermove", at(5.6, y), { altKey: true });
      await wait(50);
      expect(last()!.held!.dx).toBeCloseTo(stops - x, 2);
      send("pointerup", at(5.6, y), { altKey: true });
      expect(onMovePiece.mock.calls[0]!.slice(0, 2)).toEqual([id, expect.closeTo(stops - 3, 2)]);
    });

    it("stops a group there by the first of them, and a desk with what stands on it", async () => {
      const onMovePiece = carried();
      const onMoveGroup = vi.fn<NonNullable<RoomView3DProps["onMoveGroup"]>>(() => true);
      const desk = { id: "d", type: "table" as const, variant: "desk" as const, x: 1, y: 1.4, width: 1.4, height: 0.7 };
      const speaker = { id: "sp", type: "other" as const, variant: "speaker" as const, x: 1.1, y: 1.5, width: 0.17, height: 0.2 };
      const config = { ...ell, furniture: [desk, speaker, { ...SOFA, id: "chair", x: 0.2, y: 2.6, width: 0.6 }], tvAnchor: { x: 1.4, y: 1.5, width: 0.6, height: 0.06, screenKind: "monitor" as const }, usbStrips: [] };
      const drag = async () => {
        send("pointerdown", at(2.2, 1.95));
        send("pointermove", at(5.6, 1.95), { altKey: true });
        await wait(50);
        const { ids, dx } = last()!.held!;
        send("pointerup", at(5.6, 1.95), { altKey: true });
        return [new Set(ids), Math.round(dx * 100) / 100];
      };
      const view = await open({ above: true, config, onMovePiece, onMoveGroup, canCarry: () => true });
      expect(await drag()).toEqual([new Set(["furniture-d", "furniture-sp", "tv"]), 1.6]);
      expect(new Set(onMovePiece.mock.calls[0]![4])).toEqual(new Set(["furniture-sp", "tv"]));
      await view.set({ group: new Map([["furniture-d", true], ["furniture-chair", true]]), selectedId: "furniture-chair", config: { ...config, furniture: [...config.furniture] } });
      expect(await drag()).toEqual([new Set(["furniture-d", "furniture-sp", "tv", "furniture-chair"]), 1.6]);
      expect(onMoveGroup.mock.calls[0]![0]).toBeCloseTo(1.6, 2);
    });
  });

  it("moves the view and carries nothing while Space is held", async () => {
    const onMovePiece = carried();
    const onPick = vi.fn<(id: string | null) => void>();
    await open({ above: true, onMovePiece, onPick, canCarry: () => true, panning: true });
    send("pointerdown", at(2.8, 2));
    send("pointermove", at(3.3, 2.4));
    send("pointerup", at(3.3, 2.4));
    expect(onMovePiece).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
  });

  // Drawn over it are a frame and its handles, and the scene's own mark doubled every line.
  it("leaves a piece picked alone to the frame drawn over it, and marks it in a group and in 3D", async () => {
    const lit = () => builds.scene!.children.filter((child) => child.visible && child.name === "selection").length;
    const view = await open({ above: true, selectedId: "furniture-sofa" });
    expect(lit()).toBe(0);
    await view.set({ group: new Map([["furniture-sofa", true], ["hue-0", true]]) }, 50);
    expect(lit()).toBe(2);
    await view.set({ group: null }, 50);
    expect(lit()).toBe(0);
    await view.set({ above: false });
    expect(lit()).toBe(1);
  });

  it("says what a press at a point would be on, as the marks have it and then as it stands", async () => {
    const dropRef = { current: null as RoomDropTarget | null };
    const onAim = vi.fn<NonNullable<RoomView3DProps["onAim"]>>(() => null);
    await open({ above: true, dropRef, onAim, config: { ...room, furniture: [SOFA] } });
    const under = (x: number, y: number) => {
      const { clientX, clientY } = at(x, y);
      return dropRef.current!.pieceAt(clientX, clientY);
    };
    expect(under(SOFA.x + SOFA.width / 2, SOFA.y + SOFA.height / 2)).toBe("furniture-sofa");
    expect(under(0.3, 0.3)).toBeNull();
    onAim.mockReturnValue({ id: "hue-0" });
    expect(under(0.3, 0.3)).toBe("hue-0");
  });

  it("keeps a strip that cannot be lit dark in a room built anew, and lights it once it can be", async () => {
    const strip = { stripId: "s", startX: 1, startY: 3, endX: 4, endY: 3, ledCount: 90, mountHeightMeters: 0.5 };
    const config = { ...room, usbStrips: [strip] };
    const { set } = await open({ config, unlit: new Set(["usb-s"]) });
    const red = () => {
      let found = Number.NaN;
      builds.scene!.traverse((o) => {
        const { geometry, material } = o as Mesh<BoxGeometry, MeshBasicMaterial>;
        if (geometry?.type === "BoxGeometry" && geometry.parameters.width >= 1 && geometry.parameters.height <= 0.02 && material.toneMapped === false) found = material.color.r;
      });
      return found;
    };
    expect(red()).toBeLessThan(0.1);
    await set({ config: { ...config, furniture: [{ ...SOFA, rotation: 30 }] } });
    expect(red()).toBeLessThan(0.1);
    await set({ unlit: new Set<string>() });
    expect(red()).toBeGreaterThan(0.5);
  });

  it("says which map it is drawn from while a run of other pieces waits to be built", async () => {
    const holding = (type: "bed" | "storage") => ({ ...room, furniture: [{ ...SOFA, type }] });
    const view = await open({ above: true });
    await wait();
    const [one, two] = [holding("bed"), holding("storage")];
    await view.set({ config: one }, 50);
    expect(last()!.drawn).toBe(one);
    // Within the gap between two builds: a frame drawn meanwhile is still of the last.
    await view.set({ config: two }, 20);
    await view.set({ cameraCommand: { kind: "right", seq: 1 } }, 40);
    expect(last()!.drawn).toBe(one);
    await wait(600);
    expect(last()!.drawn).toBe(two);
    // A floor plan moved builds nothing, and is the map drawn all the same.
    const planned = { ...two, imageLayers: [] };
    await view.set({ config: planned }, 50);
    expect(last()!.drawn).toBe(planned);
    expect(last()!.height).toBe(SIZE.h);
  });

  it("takes what stands on a desk round with it under its knob, and says so to the marks", async () => {
    const dropRef = { current: null as RoomDropTarget | null };
    const desk = { id: "d", type: "table" as const, variant: "desk" as const, x: 2, y: 1.6, width: 1.4, height: 0.7 };
    const speaker = { id: "sp", type: "other" as const, variant: "speaker" as const, x: 2.1, y: 1.7, width: 0.17, height: 0.2 };
    await open({ above: true, dropRef, selectedId: "furniture-d", config: { ...room, furniture: [desk, speaker] } });
    const to = { x: -0.1, z: 0.05, turn: Math.PI / 2, scaleX: 1, scaleZ: 1 };
    act(() => dropRef.current!.holdPiece("furniture-d", { ...to, rides: true }));
    await wait(50);
    // The desk's own frame has it; only what goes along is said.
    expect(last()!.held).toMatchObject({ ids: ["furniture-sp"], dx: expect.closeTo(0.2), dy: expect.closeTo(0.1), turn: expect.closeTo(90) });
    act(() => dropRef.current!.holdPiece("furniture-d", null));
    await wait(50);
    expect(last()!.held).toBeNull();
    // Sized, it leaves them where they stand.
    act(() => dropRef.current!.holdPiece("furniture-d", { ...to, turn: 0, scaleX: 1.2 }));
    await wait(50);
    expect(last()!.held).toBeNull();
  });

  it("shows a strip along a turned desk and its monitor going round with it, where they land", async () => {
    const dropRef = { current: null as RoomDropTarget | null };
    const desk = { id: "d", type: "table" as const, variant: "desk" as const, x: 1.5, y: 1.5, width: 2, height: 0.7 };
    const strip = { stripId: "e", startX: 1.55, startY: 2.19, endX: 3.45, endY: 2.19, ledCount: 114, ledsPerMeter: 60, mountHeightMeters: 0.7 };
    const config = { ...room, furniture: [desk], usbStrips: [strip], tvAnchor: { x: 1.55, y: 1.6, width: 0.7, height: 0.06, screenKind: "monitor" as const } };
    await open({ above: true, dropRef, selectedId: "furniture-d", config });
    const [x, z] = [2.5 - config.dimensions.widthMeters / 2, 1.85 - config.dimensions.depthMeters / 2];
    act(() => dropRef.current!.holdPiece("furniture-d", { x, z, turn: Math.PI / 2, scaleX: 1, scaleZ: 1, rides: true }));
    await wait(50);
    expect(last()!.held).toMatchObject({ ids: ["tv", "usb-e"], turn: expect.closeTo(90), screenTurn: expect.closeTo(90) });
    expect(turnedBy(config, "furniture-d", 90)!.tvAnchor!.rotation).toBe(270);
  });

  it("turns the strip behind the screen with it under its knob", async () => {
    const dropRef = { current: null as RoomDropTarget | null };
    const strip = { stripId: "b", startX: 2.2, startY: 1.83, endX: 2.8, endY: 1.83, ledCount: 30 };
    const config = { ...room, furniture: [], usbStrips: [strip], tvAnchor: { x: 2.2, y: 1.8, width: 0.6, height: 0.06, screenKind: "monitor" as const } };
    await open({ above: true, dropRef, selectedId: "tv", config });
    const [x, z] = [2.5 - config.dimensions.widthMeters / 2, 1.83 - config.dimensions.depthMeters / 2];
    act(() => dropRef.current!.holdPiece("tv", { x, z, turn: Math.PI / 4, scaleX: 1, scaleZ: 1, rides: true }));
    await wait(50);
    expect(last()!.held).toMatchObject({ ids: ["usb-b"], dx: expect.closeTo(0), dy: expect.closeTo(0), turn: expect.closeTo(45) });
  });

  it("shows a monitor an older turn left facing the room set to who sits at the desk, as it lands", async () => {
    const dropRef = { current: null as RoomDropTarget | null };
    const desk = { id: "d", type: "table" as const, variant: "desk" as const, x: 1.5, y: 1.5, width: 2, height: 0.7, rotation: 90 };
    const config = { ...room, furniture: [desk], usbStrips: [], tvAnchor: { x: 2.2, y: 1.8, width: 0.6, height: 0.06, screenKind: "monitor" as const } };
    await open({ above: true, dropRef, selectedId: "furniture-d", config });
    const [x, z] = [2.5 - config.dimensions.widthMeters / 2, 1.85 - config.dimensions.depthMeters / 2];
    act(() => dropRef.current!.holdPiece("furniture-d", { x, z, turn: -Math.PI / 2, scaleX: 1, scaleZ: 1, rides: true }));
    await wait(50);
    expect(last()!.held).toMatchObject({ ids: ["tv"], turn: expect.closeTo(-90), screenTurn: expect.closeTo(0) });
    expect(turnedBy(config, "furniture-d", -90)!.tvAnchor).not.toHaveProperty("rotation");
  });

  it("shows a piece at the size its handles have it without building the room, and puts it back", async () => {
    const dropRef = { current: null as RoomDropTarget | null };
    await open({ above: true, dropRef, selectedId: "furniture-sofa" });
    const built = builds.calm.length;
    const scene = builds.scene!;
    const children = scene.children.length;
    act(() => dropRef.current!.holdPiece("furniture-sofa", { x: 0.2, z: 0.1, turn: 0, scaleX: 1.5, scaleZ: 0.5 }));
    const pivot = scene.children[scene.children.length - 1]!;
    expect(scene.children).toHaveLength(children + 1);
    expect([pivot.position.x, pivot.position.z]).toEqual([expect.closeTo(0.2), expect.closeTo(0.1)]);
    expect([pivot.children[0]!.scale.x, pivot.children[0]!.scale.z]).toEqual([1.5, 0.5]);
    act(() => dropRef.current!.holdPiece("furniture-sofa", null));
    expect(scene.children).toHaveLength(children);
    expect(builds.calm).toHaveLength(built);
  });
});
