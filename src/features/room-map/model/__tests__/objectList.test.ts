import { describe, it, expect } from "vitest";
import type { TFunction } from "i18next";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";
import { lightNames } from "../lightNames";
import { buildObjectList } from "../objectList";

/** Echoes the key plus any interpolation, so label *sourcing* stays visible in assertions. */
const t = ((key: string, opts?: Record<string, string>) =>
  opts ? `${key}(${Object.values(opts).join(",")})` : key) as unknown as TFunction;

const NAMES = lightNames(new Map(), new Map(), t);

function configWith(overrides: Partial<RoomMapConfig>): RoomMapConfig {
  return {
    ...DEFAULT_ROOM_MAP,
    imageLayers: [],
    furniture: [],
    usbStrips: [],
    hueChannels: [],
    tvAnchor: undefined,
    ...overrides,
  };
}

describe("buildObjectList", () => {
  it("returns nothing for an empty map", () => {
    expect(buildObjectList(configWith({}), NAMES, t)).toEqual([]);
  });

  it("orders rows images → tv → furniture → usb → house lights → windows and doors → hue", () => {
    const rows = buildObjectList(
      configWith({
        imageLayers: [{ id: "i1", path: "/tmp/plan.png", label: "Plan", offsetX: 0, offsetY: 0, scale: 1 }],
        tvAnchor: { x: 0, y: 0, width: 1, height: 1 },
        furniture: [{ id: "f1", type: "sofa", x: 0, y: 0, width: 1, height: 1 }],
        usbStrips: [{ stripId: "s1", startX: 0, startY: 0, endX: 1, endY: 0, ledCount: 60 }],
        hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0 }],
        structures: [
          { id: "l1", kind: "light", x: 1, y: 1, fixture: "spot" },
          { id: "w1", kind: "window", x: 0, y: 2, width: 1, sillMeters: 0.9, heightMeters: 1.2 },
          { id: "w2", kind: "window", x: 3, y: 0, width: 1, sillMeters: 0.9, heightMeters: 1.2 },
          { id: "d1", kind: "door", x: 5, y: 2, width: 0.9, heightMeters: 2, hinge: "left", swing: "in" },
        ],
      }),
      NAMES,
      t,
    );

    expect(rows.map((r) => r.type)).toEqual(["image", "tv", "furniture", "usb", "decor", "window", "window", "door", "hue"]);
    expect(rows.filter((r) => r.type === "window").map((r) => [r.id, r.label])).toEqual([
      ["window-w1", "roomMap:wallItem.window"],
      ["window-w2", "roomMap:wallItem.window 2"],
    ]);
    expect(rows.find((r) => r.type === "decor")?.id).toBe("decor-l1");
    expect(rows.find((r) => r.type === "door")).toMatchObject({ id: "door-d1", label: "roomMap:wallItem.door" });
  });

  it("tells two monitors apart by number, the followed one first, or by the names they were given", () => {
    const monitor = { id: "m", type: "other" as const, variant: "monitor" as const, x: 2, y: 0.1, width: 0.6, height: 0.2 };
    const tvAnchor = { x: 1.3, y: 0.1, width: 0.6, height: 0.05, screenKind: "monitor" as const };
    const names = (over: Partial<RoomMapConfig>) => buildObjectList(configWith(over), NAMES, t).map((row) => row.label);
    const word = "roomMap:inspector.screenKind.monitor";
    // The two words are one in every language.
    const same = ((key: string) => (key === "roomMap:furniture.variant.monitor" ? word : key)) as unknown as TFunction;
    const both = buildObjectList(configWith({ tvAnchor, furniture: [monitor, { ...monitor, id: "n" }] }), NAMES, same).map((row) => row.label);
    expect(both).toEqual([word, `${word} 2`, `${word} 3`]);
    expect(names({ tvAnchor: { ...tvAnchor, label: "Film" }, furniture: [{ ...monitor, label: "Chat" }] })).toEqual(["Film", "Chat"]);
    expect(names({ tvAnchor: { ...tvAnchor, screenKind: "tv" }, furniture: [monitor] })).toEqual(["roomMap:objectPanel.tvLabel", "roomMap:furniture.variant.monitor"]);
    expect(names({ tvAnchor: { ...tvAnchor, label: "  " } })).toEqual([word]);
  });

  it("calls the screen a monitor where it is drawn as one, picked or standing on a desk", () => {
    const named = (over: Partial<RoomMapConfig>) => buildObjectList(configWith(over), NAMES, t).find((r) => r.type === "tv")?.label;
    const tvAnchor = { x: 1.3, y: 0.1, width: 0.7, height: 0.05 };
    expect(named({ tvAnchor })).toBe("roomMap:objectPanel.tvLabel");
    expect(named({ tvAnchor: { ...tvAnchor, screenKind: "monitor" } })).toBe("roomMap:inspector.screenKind.monitor");
    const furniture = [{ id: "d", type: "table" as const, variant: "desk" as const, x: 1, y: 0, width: 1.4, height: 0.7 }];
    expect(named({ tvAnchor, furniture })).toBe("roomMap:inspector.screenKind.monitor");
    expect(named({ tvAnchor: { ...tvAnchor, screenKind: "tv" }, furniture })).toBe("roomMap:objectPanel.tvLabel");
  });

  it("prefixes each id by kind, and leaves the TV anchor unprefixed", () => {
    const rows = buildObjectList(
      configWith({
        imageLayers: [{ id: "i1", path: "/tmp/plan.png", label: "Plan", offsetX: 0, offsetY: 0, scale: 1 }],
        tvAnchor: { x: 0, y: 0, width: 1, height: 1 },
        furniture: [{ id: "f1", type: "sofa", x: 0, y: 0, width: 1, height: 1 }],
        usbStrips: [{ stripId: "s1", startX: 0, startY: 0, endX: 1, endY: 0, ledCount: 60 }],
        hueChannels: [{ channelIndex: 3, x: 0, y: 0, z: 0 }],
      }),
      NAMES,
      t,
    );

    expect(rows.map((r) => r.id)).toEqual(["img-i1", "tv", "furniture-f1", "usb-s1", "hue-3"]);
  });

  it("keys a Hue row on channelIndex, not on array position", () => {
    const rows = buildObjectList(
      configWith({ hueChannels: [{ channelIndex: 5, x: 0, y: 0, z: 0 }] }),
      NAMES,
      t,
    );

    expect(rows[0].id).toBe("hue-5");
  });

  it("prefers an author-supplied label over the translated fallback", () => {
    const rows = buildObjectList(
      configWith({
        furniture: [{ id: "f1", type: "chair", x: 0, y: 0, width: 1, height: 1, label: "Reading chair" }],
        hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0, label: "Left wall" }],
      }),
      NAMES,
      t,
    );

    expect(rows.map((r) => r.label)).toEqual(["Reading chair", "Left wall"]);
  });

  it("falls back to the furniture-type key, and names a Hue channel as the canvas and inspector do", () => {
    const rows = buildObjectList(
      configWith({
        furniture: [{ id: "f1", type: "table", x: 0, y: 0, width: 1, height: 1 }],
        // Ordinal 0, bridge id 3: the list once said "Hue 1" while the canvas said #3.
        hueChannels: [
          { channelIndex: 0, channelId: 3, x: 0, y: 0, z: 0 },
          { channelIndex: 1, x: 0, y: 0, z: 0 },
        ],
      }),
      NAMES,
      t,
    );

    expect(rows[0].label).toBe("roomMap:furniture.type.table");
    expect(rows[1].label).toBe("roomMap:hueChannel.defaultLabel(#3)");
    expect(rows[2].label).toBe("roomMap:hueChannel.unresolvedLabel");
  });

  it("numbers furniture that shares a name, a name of its own included", () => {
    const at = { x: 0, y: 0, width: 0.45, height: 0.4 };
    const nightstand = { type: "storage" as const, variant: "nightstand" as const, ...at };
    const rows = buildObjectList(
      configWith({ furniture: [{ id: "a", ...nightstand }, { id: "b", type: "bed", ...at }, { id: "c", ...nightstand }, { id: "d", ...nightstand, label: "Mine" }, { id: "e", type: "sofa", ...at, label: "Mine" }] }),
      NAMES,
      t,
    );
    const name = "roomMap:furniture.variant.nightstand";
    expect(rows.map((r) => r.label)).toEqual([name, "roomMap:furniture.type.bed", `${name} 2`, "Mine", "Mine 2"]);
  });

  it("carries lock state and the Hue zone assignment through onto the row", () => {
    const rows = buildObjectList(
      configWith({
        furniture: [{ id: "f1", type: "sofa", x: 0, y: 0, width: 1, height: 1, locked: true }],
        hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0, zoneId: "zone-a" }],
      }),
      NAMES,
      t,
    );

    expect(rows[0].locked).toBe(true);
    expect(rows[1].zoneId).toBe("zone-a");
  });

  it("omits the TV row entirely when no anchor is placed", () => {
    const rows = buildObjectList(configWith({ tvAnchor: undefined }), NAMES, t);
    expect(rows.some((r) => r.type === "tv")).toBe(false);
  });
});
