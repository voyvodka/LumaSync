import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ImageLayer } from "@/shared/contracts/roomMap";

import { useFloorPlans } from "../useFloorPlans";

const files = vi.hoisted(() => ({ read: vi.fn<(path: string) => Promise<Uint8Array>>() }));
vi.mock("../../roomMapFilesApi", () => ({ readRoomMapImage: files.read }));

const layer = (id: string, over: Partial<ImageLayer> = {}): ImageLayer => ({ id, path: `/${id}.png`, label: id, offsetX: 80, offsetY: 0, scale: 0.5, ...over });
const open = (layers: ImageLayer[], wanted = true) =>
  renderHook((props: { layers: ImageLayer[]; wanted: boolean }) => useFloorPlans(props.layers, props.wanted), { initialProps: { layers, wanted } });
const settle = () => act(async () => {});

beforeEach(() => {
  files.read.mockReset().mockResolvedValue(new Uint8Array([1]));
  vi.spyOn(HTMLImageElement.prototype, "decode").mockResolvedValue(undefined);
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(1600);
  vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(800);
});
afterEach(() => vi.restoreAllMocks());

describe("useFloorPlans", () => {
  it("lays each picture where it is stored, in metres, once it has been read", async () => {
    const { result } = open([layer("a", { opacity: 60 })]);
    expect(result.current).toEqual([]);
    await settle();
    expect(result.current).toEqual([{ id: "a", image: expect.any(HTMLImageElement), opacity: 0.6, x: 1, y: 0, width: 10, depth: 5 }]);
  });

  it("reads none of them until it is wanted, and lets them go when it is not", async () => {
    const { result, rerender } = open([layer("a")], false);
    await settle();
    expect(files.read).not.toHaveBeenCalled();
    rerender({ layers: [layer("a")], wanted: true });
    await settle();
    expect(result.current).toHaveLength(1);
    rerender({ layers: [layer("a")], wanted: false });
    expect(result.current).toEqual([]);
  });

  it("reads a file once, whatever is changed of the layer, and only the new one as a second comes", async () => {
    const { result, rerender } = open([layer("a")]);
    await settle();
    rerender({ layers: [layer("a", { offsetX: 160 })], wanted: true });
    expect(result.current[0]!.x).toBe(2);
    rerender({ layers: [layer("a"), layer("b")], wanted: true });
    expect(result.current.map((plan) => plan.id)).toEqual(["a"]);
    await settle();
    expect(result.current.map((plan) => plan.id)).toEqual(["a", "b"]);
    expect(files.read.mock.calls.map(([path]) => path)).toEqual(["/a.png", "/b.png"]);
  });

  it("leaves out one that cannot be read, and says so in the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    files.read.mockImplementation((path) => (path === "/a.png" ? Promise.reject(new Error("gone")) : Promise.resolve(new Uint8Array([1]))));
    const { result } = open([layer("a"), layer("b")]);
    await settle();
    expect(result.current.map((plan) => plan.id)).toEqual(["b"]);
    expect(log).toHaveBeenCalledOnce();
  });
});
