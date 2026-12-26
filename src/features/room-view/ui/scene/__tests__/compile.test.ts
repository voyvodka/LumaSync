import { BufferGeometry, Group, Mesh, OrthographicCamera, Scene, type WebGLRenderer } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";

import { compileScene } from "../compile";

afterEach(() => vi.restoreAllMocks());

/** A scene of `count` meshes, and a renderer that takes `ms` of the page's time for each. */
function slow(count: number, ms: number) {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const scene = new Scene();
  const inner = new Group();
  scene.add(inner);
  for (let i = 0; i < count; i++) inner.add(new Mesh(new BufferGeometry()));
  const compileAsync = vi.fn(async () => {
    now += ms;
  });
  const renderer = { compileAsync } as unknown as Pick<WebGLRenderer, "compileAsync">;
  return { scene, renderer, compileAsync, run: (prepare?: () => () => void) => compileScene(renderer, scene, new OrthographicCamera(), prepare) };
}

describe("compileScene", () => {
  it("asks for every object's programs with room for a press in between, and puts the renderer back each time", async () => {
    const { scene, compileAsync, run } = slow(10, 5);
    let set = 0;
    const slices: number[] = [];
    const done = run(() => {
      expect(set++).toBe(0);
      const from = compileAsync.mock.calls.length;
      return () => {
        set--;
        slices.push(compileAsync.mock.calls.length - from);
      };
    });
    expect(set).toBe(0);
    expect(compileAsync.mock.calls.length).toBeLessThan(10);
    await done;
    expect(slices).toEqual([2, 2, 2, 2, 2]);
    expect(compileAsync).toHaveBeenLastCalledWith(expect.any(Mesh), expect.anything(), scene);
  });

  // One asked of before it was linked held the page for as long as that took.
  it("waits for every program the renderer has before it asks one anything", async () => {
    const { scene, renderer } = slow(1, 1);
    const asked: string[] = [];
    let looks = 0;
    const program = (name: string, ready: () => boolean) => ({ isReady: ready, getUniforms: () => asked.push(`${name} after ${looks}`) });
    const info = { programs: [program("a", () => true), program("b", () => ++looks > 2)] } as unknown as WebGLRenderer["info"];
    await compileScene({ ...renderer, info }, scene, new OrthographicCamera());
    expect(asked).toEqual(["a after 3", "b after 3"]);
  });

  it("stops at a scene freed meanwhile", async () => {
    const { scene, compileAsync, run } = slow(10, 5);
    const done = run();
    scene.clear();
    await done;
    expect(compileAsync).toHaveBeenCalledTimes(2);
  });
});
