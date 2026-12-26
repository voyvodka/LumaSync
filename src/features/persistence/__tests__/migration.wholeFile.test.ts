/**
 * Whole settings files from released builds, upgraded through the real loader. The per-step suites
 * start from hand-made states; a setting no step mentions is only missed here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SHELL_STATE_SCHEMA_VERSION, type ShellState } from "@/shared/contracts/shell";
import { isOutsideRoom, resolveHueChannelWorld, resolveHueChannelWorldZ } from "@/features/room-map/model/hueChannelPosition";
import { seedChannelPlacements } from "@/features/room-map/model/hueChannelSeeding";
import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import { backend } from "@/features/shell/__tests__/support/windowTestHarness";

import { loadShellState } from "../windowShellState";
import { WHOLE_FILES, wholeFile, type StoredState } from "./support/wholeFiles";

const harness = await vi.hoisted(() => import("@/features/shell/__tests__/support/windowTestHarness"));

vi.mock("@tauri-apps/api/core", () => harness.tauriCoreModule);
vi.mock("@tauri-apps/api/window", () => harness.tauriWindowModule);
vi.mock("@tauri-apps/api/event", () => harness.tauriEventModule);

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  harness.resetWindowHarness();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function upgrade(state: StoredState): Promise<StoredState> {
  backend.seed(state);
  const seen = await loadShellState();
  const stored = backend.state() as StoredState;
  expect(JSON.parse(JSON.stringify(seen))).toEqual(stored);
  return stored;
}

function leaves(value: unknown, at = "", out = new Map<string, string>()): Map<string, string> {
  if (typeof value === "object" && value !== null && Object.keys(value).length > 0) {
    for (const [key, child] of Object.entries(value)) leaves(child, at ? `${at}.${key}` : key, out);
  } else out.set(at, JSON.stringify(value) ?? "undefined");
  return out;
}

/** Every value an upgrade may drop or rewrite. Any other that differs is a setting the user lost. */
const MAY_CHANGE = [
  /^schemaVersion$/,
  // Read by nothing: steps 6 → 7, 8 → 9, 9 → 10 and 12 → 13.
  /^(startupEnabled|roomMapVersion|lightingMode\.targets(\.\d+)?)$/,
  /^(ledPreviewPopupVisible|ledTwinEnabledTest|lastLedTestPattern|ledPreviewHintShown)$/,
  /^(ledPreviewPopupCenter[XY]|hueOnboardingStep)$/,
  // Moved into the zones and the lights' positions, which the tests below follow.
  /^hueChannelRegionOverrides\./,
  /^roomMap\.hueZones\./,
  /^roomMap\.zones(\.\d+\.(center|scale|channelIndices).*)?$/,
  /^roomMap\.hueChannels\.\d+\.(x|y|z|zoneId|zoneRelativePosition\..)$/,
];

/** Where each light stands, by area and index: a step may reorder the list or stamp the area. */
function lights(state: ShellState): Map<string, number[]> {
  const { hueChannels = [], zones = [] } = state.roomMap ?? {};
  return new Map(
    hueChannels.map((channel) => {
      const world = resolveHueChannelWorld(channel, zones);
      const area = channel.entertainmentAreaId ?? state.lastHueAreaId ?? "none";
      return [`${area}#${channel.channelIndex}`, [world.x, world.y, resolveHueChannelWorldZ(channel, zones)]];
    }),
  );
}

describe("a settings file from a released build", () => {
  it("covers 1.5.4 and the last candidate", () => {
    const versions = new Set(WHOLE_FILES.map(([, state]) => state.schemaVersion));
    expect([...versions].sort()).toEqual([3, 6]);
  });

  it("keeps a second monitor, the screen's name, and what a later build said of either", async () => {
    const before = wholeFile("v1.5.5-rc.6/upgraded-full-room");
    const monitor = { id: "furniture-2", type: "other", variant: "monitor", x: 2.1, y: 0.14, width: 0.598, height: 0.2, rotation: 200, screenAspect: "9:16", screenStyle: "arm" };
    const later = { ...monitor, id: "furniture-3", variant: "hologram", screenAspect: "1:1", screenStyle: "rail" };
    const room = { ...before.roomMap!, furniture: [...before.roomMap!.furniture, monitor, later], tvAnchor: { x: 1.5, y: 0.1, width: 0.6, height: 0.05, label: "Main" } };
    const stored = await upgrade({ ...before, roomMap: room } as StoredState);
    expect(stored.roomMap!.furniture.slice(-2)).toEqual([monitor, later]);
    expect(stored.roomMap!.tvAnchor).toEqual(room.tvAnchor);
    expect(stored.schemaVersion).toBe(SHELL_STATE_SCHEMA_VERSION);
  });

  it.each(WHOLE_FILES)("%s keeps every setting", async (_name, before) => {
    const after = await upgrade(structuredClone(before));

    expect(after.schemaVersion).toBe(SHELL_STATE_SCHEMA_VERSION);
    const now = leaves(after);
    const lost = [...leaves(before)]
      .filter(([path, value]) => now.get(path) !== value && !MAY_CHANGE.some((pattern) => pattern.test(path)))
      .map(([path, value]) => `${path} was ${value}, is ${now.get(path)}`);
    expect(lost).toEqual([]);
  });

  // An older build saves the whole object back, so it can hold what a later one put there.
  it.each(WHOLE_FILES)("%s carries the brand lights of a later build along", async (_name, before) => {
    const lights = { took: [], rows: [{ id: "7c1f", brand: "govee", later: { kept: true } }], later: 1 };
    const after = await upgrade({ ...structuredClone(before), lights, lightsUnread: "x" });
    expect(after.lights).toEqual(lights);
    expect(after.lightsUnread).toBe("x");
  });

  it.each(WHOLE_FILES)("%s is written once and then left alone", async (_name, before) => {
    const after = await upgrade(structuredClone(before));
    const written = backend.replaces().length;

    expect(await loadShellState()).toEqual(after);
    expect(backend.replaces()).toHaveLength(written);
  });

  // A region override moves its light on purpose, so a file that has one is not in this list.
  it.each(["v1.5.4/half-filled", "v1.5.5-rc.6/upgraded-hue"])("%s keeps every light where it stood", async (name) => {
    const before = wholeFile(name);
    const after = lights(await upgrade(structuredClone(before)));

    for (const [light, at] of lights(before)) {
      at.forEach((value, axis) => expect(after.get(light)![axis], light).toBeCloseTo(value, 6));
    }
  });

  // 1.5.4 and the candidates moved every unbound light by metres when the room was resized.
  it.each(["v1.5.4/full-room", "v1.5.5-rc.6/upgraded-full-room", "v1.5.5-rc.6/hue-room"])(
    "%s gives the lights a resize moved back to the bridge, and only those",
    async (name) => {
      const before = wholeFile(name);
      const { hueChannels, zones } = (await upgrade(structuredClone(before))).roomMap!;

      expect(hueChannels.filter((channel) => isOutsideRoom(channel, zones)).map((channel) => channel.channelIndex)).toEqual([0, 1]);
      // The two in a zone stood where the zone had them, so the resize never touched them.
      const was = lights(before);
      const is = lights({ ...before, roomMap: { ...before.roomMap!, hueChannels, zones } });
      for (const light of [...was.keys()].slice(2)) {
        is.get(light)!.forEach((value, axis) => expect(value).toBeCloseTo(was.get(light)![axis]!, 6));
      }

      const live = [0, 1, 2, 3].map((index) => ({ index, channelId: index, positionX: index / 10, positionY: -0.5, positionZ: null })) as HueAreaChannelInfo[];
      const { resolved } = seedChannelPlacements(live, hueChannels, zones);
      expect(resolved.slice(0, 2).map(({ x, y }) => [x, y])).toEqual([[0, -0.5], [0.1, -0.5]]);
      const named = before.roomMap!.hueChannels[0]!;
      expect([resolved[0]!.label, resolved[0]!.locked]).toEqual([named.label, named.locked]);
      expect(resolved.some((channel) => isOutsideRoom(channel, zones))).toBe(false);
    },
  );

  it("carries the port, the hardware and the layout into the strip", async () => {
    const before = wholeFile("v1.5.4/usb");
    const after = await upgrade(structuredClone(before));

    expect(after.ledStrips).toHaveLength(1);
    expect(after.ledStrips![0]).toMatchObject({
      enabled: true,
      transport: { kind: "serial", portName: "COM5" },
      hardware: { firmwareProfile: "adalight", chipType: "sk6812-rgbw" },
      layout: before.ledCalibration,
    });
  });

  it("carries a candidate's WLED device into the strip", async () => {
    const before = wholeFile("v1.5.5-rc.6/wled-beta");
    const after = await upgrade(structuredClone(before));

    expect(after.ledStrips).toHaveLength(1);
    expect(after.ledStrips![0]!.transport).toEqual({ kind: "wled", sink: before.lastWledSink });
  });

  it("recovers the zone 1.5.4's Lights tab stored where nothing read it", async () => {
    const after = await upgrade(wholeFile("v1.5.4/hue"));

    expect(after.roomMap!.zones.map((zone) => zone.name)).toEqual(["Hue zone 1", "Hue zone 2"]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("recovering Hue zones"), expect.anything());
  });
});
