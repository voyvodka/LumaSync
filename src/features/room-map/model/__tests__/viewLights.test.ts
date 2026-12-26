import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import { DEFAULT_ROOM_MAP, type HueZone, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { backlightOf } from "../backlight";
import { lightNames } from "../lightNames";
import { buildViewLights, resolveViewSelection, type ViewLightSources } from "../viewLights";

const t = ((key: string, opts?: Record<string, string>) =>
  opts ? `${key} ${JSON.stringify(opts)}` : key) as unknown as TFunction;

const zone: HueZone = {
  id: "z1",
  name: "Sofa",
  entertainmentAreaId: "a",
  centerX: 0,
  centerY: 0,
  centerZ: 0,
  scaleX: 1,
  scaleY: 1,
  scaleZ: 1,
  channelIndices: [0],
  borderColor: "var(--lm-zone-4)",
};

const config: RoomMapConfig = {
  ...DEFAULT_ROOM_MAP,
  hueChannels: [
    { channelIndex: 2, channelId: 7, x: 0, y: 0, z: 0, label: "Shelf" },
    { channelIndex: 0, channelId: 3, x: 0, y: 0, z: 0, zoneId: "z1" },
    { channelIndex: 1, x: 0, y: 0, z: 0 },
  ],
  usbStrips: [{ stripId: "s1", startX: 0, startY: 0, endX: 1, endY: 0, ledCount: 60 } as RoomMapConfig["usbStrips"][number]],
  furniture: [{ id: "sofa", type: "sofa", x: 1, y: 1, width: 2, height: 0.9 }],
  tvAnchor: { x: 1, y: 0, width: 1.2, height: 0.1 },
  zones: [zone],
};

const sources = (over: Partial<ViewLightSources> = {}): ViewLightSources => ({
  config,
  zones: [zone],
  areaChannels: [
    { index: 0, channelId: 3, lightIds: ["l-a", "l-b"], positionX: 0, positionY: 0, positionZ: null, lightCount: 2, autoRegion: "" },
  ] satisfies HueAreaChannelInfo[],
  liveChannelIds: new Set([3]),
  families: new Map([[0, "floorLamp"]]),
  names: lightNames(new Map(), [], t),
  ...over,
});

describe("buildViewLights", () => {
  it("lists Hue channels by index, then strips, and no screen", () => {
    expect(buildViewLights(sources(), t).map((l) => l.id)).toEqual(["hue-0", "hue-1", "hue-2", "usb-s1"]);
  });

  it("carries a channel's zone, fixture, light count and the lights to identify", () => {
    const [first] = buildViewLights(sources(), t);
    expect(first).toMatchObject({
      zone: "Sofa",
      family: "floorLamp",
      lightCount: 2,
      lightIds: ["l-a", "l-b"],
      ghost: false,
      unmatched: false,
    });
  });

  it("tells a light the bridge has not been asked about from one it was never matched to", () => {
    const unread = (over?: Partial<ViewLightSources>) => Object.fromEntries(buildViewLights(sources(over), t).map((l) => [l.id, l.unread]));
    expect(unread({ areaChannels: [], liveChannelIds: null })).toEqual({ "hue-0": true, "hue-1": false, "hue-2": true, "usb-s1": false });
    expect(unread()["hue-0"]).toBe(false);
  });

  it("knows a lamp's own colour by the lamp, from the room or from the bridge, and not by a channel of two", () => {
    const keyed = (lightKey?: string, fromBridge?: string) => {
      const channels = [{ ...config.hueChannels[1]!, lightKey }];
      const [info] = sources().areaChannels;
      return buildViewLights(sources({ config: { ...config, hueChannels: channels }, areaChannels: [{ ...info!, lightKey: fromBridge }] }), t)[0]!.paintKey;
    };
    expect([keyed("svc:0"), keyed(undefined, "svc:2"), keyed("a:0+b:0"), keyed()]).toEqual(["hue:svc", "hue:svc", null, null]);
  });

  it("guesses nothing the bridge has not said", () => {
    const lights = buildViewLights(sources(), t);
    const unmatched = lights.find((l) => l.id === "hue-1");
    expect(unmatched).toMatchObject({ family: null, lightCount: null, lightIds: [], unmatched: true, ghost: false });
  });

  it("marks a matched channel the bridge no longer reports as a ghost, and none before the bridge is read", () => {
    expect(buildViewLights(sources(), t).find((l) => l.id === "hue-2")?.ghost).toBe(true);
    expect(buildViewLights(sources({ liveChannelIds: null }), t).find((l) => l.id === "hue-2")?.ghost).toBe(false);
  });

  it("names a channel by the user's label, else as the bridge calls the lamp, else by its number", () => {
    const named = (names: ReadonlyMap<number, string>) => buildViewLights(sources({ names: lightNames(names, [{ id: "tv", transport: { kind: "serial", portName: "COM3" }, name: "Screen strip" }], t) }), t).map((l) => l.name);
    expect(named(new Map([[0, "Reading lamp"], [2, "Bridge's own"]]))).toEqual(["Reading lamp", "roomMap:hueChannel.unresolvedLabel", "Shelf", expect.any(String)]);
    expect(named(new Map())[0]).toContain("#3");
  });
});

describe("buildViewLights — house lights", () => {
  const withLamp = { ...config, structures: [{ id: "dining", kind: "light", x: 1, y: 1, fixture: "pendant" }] } as RoomMapConfig;

  it("lists them after the Hue lights, to be driven by one", () => {
    expect(buildViewLights(sources({ config: withLamp }), t).map((l) => l.id)).toEqual(["hue-0", "hue-1", "hue-2", "decor-dining", "usb-s1"]);
  });

  it("lists none, and shows none as selected, with no Hue light in the area", () => {
    const bare = { ...withLamp, hueChannels: [] };
    expect(buildViewLights(sources({ config: bare }), t).some((l) => l.kind === "decor")).toBe(false);
    expect(resolveViewSelection(withLamp, "decor-dining")).toBe("decor-dining");
    expect(resolveViewSelection(bare, "decor-dining")).toBeNull();
  });
});

describe("resolveViewSelection", () => {
  it("shows a light or a strip as selected, and for the screen the strip behind it", () => {
    expect(resolveViewSelection(config, "hue-0")).toBe("hue-0");
    expect(resolveViewSelection(config, "usb-s1")).toBe("usb-s1");
    expect(resolveViewSelection(config, "tv")).toBeNull();
    const behind = { ...config, usbStrips: [{ stripId: "s2", startX: 1, startY: 0.05, endX: 2.2, endY: 0.05, ledCount: 60 }] };
    expect(backlightOf(behind)?.strip.stripId).toBe("s2");
    expect(resolveViewSelection(behind, "tv")).toBe("usb-s2");
  });

  it("shows nothing for furniture, a gone object or no selection", () => {
    expect(resolveViewSelection(config, "furniture-sofa")).toBeNull();
    expect(resolveViewSelection(config, "hue-9")).toBeNull();
    expect(resolveViewSelection(config, null)).toBeNull();
  });
});
