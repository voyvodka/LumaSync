import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { frameRevision, readRoomLights } from "../../src/features/room-view/model/roomLightsFrame";
import type { EffectId } from "../../src/shared/contracts/effects";
import { DEFAULT_EFFECT } from "../../src/shared/contracts/mode";
import { ROOM_LIGHTS_EVENTS, type RoomLightsLayout } from "../../src/shared/contracts/roomLights";
import * as events from "../events";
import { closeRoomLights, holdRoomPicture, isRoomWatched, openRoomLights, ROOM_FRAME_MS, SLOW_ROOM_FRAME_MS } from "../roomLights";
import { ROOM_MAP_PRESETS } from "../roomMaps";
import { SCENARIOS } from "../scenarios";
import { type MockWorld, mutate, setWorld } from "../state";

const frames: ArrayBuffer[] = [];
const open = (slow = false) => openRoomLights({ onmessage: (frame) => frames.push(frame) }, slow);
const run = (mode: MockWorld["lighting"]["mode"]) =>
  mutate((world) => {
    world.lighting = { ...world.lighting, mode };
  });

describe("the strips' own colours", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    frames.length = 0;
    setWorld(SCENARIOS["room-strips"].build());
    holdRoomPicture(false);
  });
  afterEach(() => {
    closeRoomLights();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("names the strips that are lit and plays each a colour for every LED, 15 times a second", () => {
    const { layout } = open();
    expect(layout.strips).toEqual([{ id: "tv", leds: 164 }, { id: "desk", leds: 164 }]);
    vi.advanceTimersByTime(ROOM_FRAME_MS * 15);
    expect(frames).toHaveLength(15);
    const [first, last] = [frames[0]!, frames[frames.length - 1]!].map((frame) => readRoomLights(frame, layout)!);
    expect([...first!.strips.keys()]).toEqual(["tv", "desk"]);
    expect(first!.strips.get("tv")).not.toEqual(last!.strips.get("tv"));
  });

  it("plays a painted light in its own colours, a lamp's zones in the order of their segments", () => {
    setWorld(SCENARIOS.furnished.build());
    const zone = { x: 0, y: 0, z: 0, zOrigin: "user" as const };
    const lamp = (channelId: number, lightKey: string) => ({ channelIndex: channelId, channelId, lightKey, ...zone });
    mutate((world) => {
      world.shellState.roomMap = { ...ROOM_MAP_PRESETS.strips.build()!, hueChannels: [lamp(0, "signe:1"), lamp(1, "bulb:0"), lamp(2, "signe:0")] };
    });
    const blue = { from: 0, to: 5000, r: 0, g: 0, b: 255 };
    run({ kind: "solid", targets: ["hue"], solid: { r: 10, g: 200, b: 30, brightness: 1, painted: { "hue:signe": [blue], "hue:gone": [blue] } } });
    const { layout } = open();
    vi.advanceTimersByTime(ROOM_FRAME_MS);
    const { lamps } = readRoomLights(frames[0]!, layout)!;
    expect([0, 1, 2].map((channel) => Array.from(lamps.get(channel)!))).toEqual([[10, 200, 30], [10, 200, 30], [0, 0, 255]]);
  });

  it("plays each channel of the room's lamps by where it is, while the bridge is lit", () => {
    setWorld(SCENARIOS.furnished.build());
    const zone = { y: 0, z: 0, zOrigin: "user" as const };
    mutate((world) => {
      world.shellState.roomMap = { ...ROOM_MAP_PRESETS.strips.build()!, hueChannels: [{ channelIndex: 0, channelId: 5, x: -1, ...zone }, { channelIndex: 1, channelId: 2, x: 1, ...zone }] };
    });
    expect(open().layout.lamps).toEqual([]);
    run({ kind: "ambilight", targets: ["usb", "hue"] });
    const { layout } = open();
    expect(layout.lamps).toEqual([5, 2]);
    vi.advanceTimersByTime(ROOM_FRAME_MS);
    const { lamps } = readRoomLights(frames[0]!, layout)!;
    expect(lamps.get(5)).not.toEqual(lamps.get(2));

    // With no strip in the run the lamps play on by themselves.
    run({ kind: "ambilight", targets: ["hue"] });
    const alone = open().layout;
    expect(alone).toMatchObject({ strips: [], lamps: [5, 2] });
    vi.advanceTimersByTime(ROOM_FRAME_MS);
    expect(readRoomLights(frames[frames.length - 1]!, alone)!.lamps.size).toBe(2);
  });

  it("plays 5 a second for a slow computer", () => {
    open(true);
    vi.advanceTimersByTime(SLOW_ROOM_FRAME_MS * 5);
    expect(frames).toHaveLength(5);
  });

  it("sends a colour that stays once, and so a film that is held still", () => {
    open();
    run({ kind: "solid", solid: { r: 10, g: 200, b: 30, brightness: 1 } });
    vi.advanceTimersByTime(1000);
    expect(frames).toHaveLength(1);
    expect([...new Uint8Array(frames[0]!).slice(-3)]).toEqual([10, 200, 30]);
    run({ kind: "ambilight" });
    holdRoomPicture(true);
    vi.advanceTimersByTime(1000);
    expect(frames).toHaveLength(2);
  });

  it("breathes with the whole strip and scans it with a few LEDs, each in its one colour", () => {
    const leds = (id: EffectId) => {
      run({ kind: "effect", effect: { ...DEFAULT_EFFECT, id, palette: undefined, colors: undefined } });
      const from = frames.length;
      vi.advanceTimersByTime(4000);
      return frames.slice(from).map((frame) => [...new Uint8Array(frame, 16)].filter((_, i) => i % 3 === 0).slice(0, 164));
    };
    open();
    const breaths = leds("breathe");
    for (const breath of breaths) expect(new Set(breath).size).toBe(1);
    expect(Math.min(...breaths.flat())).toBeLessThan(Math.max(...breaths.flat()) / 2);
    for (const scan of leds("scanner")) {
      expect(Math.max(...scan)).toBeGreaterThan(200);
      expect(scan.filter((level) => level === 0).length).toBeGreaterThan(82);
    }
  });

  it("tells of a strip that goes out before a frame without it, and says and sends nothing for an Off", () => {
    const told: RoomLightsLayout[] = [];
    vi.spyOn(events, "emitMockEvent").mockImplementation((name, payload) => {
      if (name === ROOM_LIGHTS_EVENTS.LAYOUT) told.push(payload as RoomLightsLayout);
      return Promise.resolve();
    });
    open();
    vi.advanceTimersByTime(ROOM_FRAME_MS);
    mutate((world) => {
      world.shellState = { ...world.shellState, ledStrips: world.shellState.ledStrips!.map((strip) => (strip.id === "tv" ? { ...strip, enabled: false } : strip)) };
    });
    expect(told.map(({ strips }) => strips.map(({ id }) => id))).toEqual([["desk"]]);
    vi.advanceTimersByTime(ROOM_FRAME_MS);
    expect(frameRevision(frames[frames.length - 1]!)).toBe(told[0]!.layoutRevision);

    const sent = frames.length;
    run({ kind: "off" });
    vi.advanceTimersByTime(1000);
    expect(told).toHaveLength(1);
    expect(frames).toHaveLength(sent);
  });

  it("tells of a run that has neither strip nor lamp, and sends it no frame", () => {
    const told: RoomLightsLayout[] = [];
    vi.spyOn(events, "emitMockEvent").mockImplementation((name, payload) => {
      if (name === ROOM_LIGHTS_EVENTS.LAYOUT) told.push(payload as RoomLightsLayout);
      return Promise.resolve();
    });
    open();
    vi.advanceTimersByTime(ROOM_FRAME_MS);
    mutate((world) => {
      world.lightsSay = {};
      world.lighting = { ...world.lighting, mode: { kind: "ambilight", targets: ["hue"] } };
    });
    vi.advanceTimersByTime(1000);
    expect(told).toMatchObject([{ strips: [], lamps: [] }]);
    expect(frames).toHaveLength(1);
  });

  it("ends with the feed it names, and leaves a newer one alone", () => {
    const old = open().subscription;
    const { subscription } = open();
    closeRoomLights(old);
    expect(isRoomWatched()).toBe(true);
    closeRoomLights(subscription);
    expect(isRoomWatched()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
