import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import { REMOVED_ROOMS_MAX, type StoredChangedRoom, type StoredRemovedRoom, type StoredRoomCopies } from "@/shared/contracts/roomCopies";
import type { StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { DEFAULT_ROOM_MAP, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { SavedStrip } from "@/features/strips/model/placementStrip";

import { copyAfterOutside, copyOfNow, putBackKept, putBackOpen, setRoomAside, takeRoomIn, withCopy } from "../roomCopies";
import { removedRoomName } from "../roomNames";
import { roomVersion } from "../roomVersion";
import { normalizeRoomCopies } from "../storedRooms";
import parity from "./fixtures/roomCopies.parity.json";

const t = ((key: string, words?: { N?: string }) => (key === "roomMap:rooms.defaultName" ? `Room ${words?.N}` : key)) as unknown as TFunction;
const piece = (id: string) => ({ id, type: "sofa" as const, x: 1, y: 2, width: 2, height: 1 });
const room = (patch: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, ...patch });
const furnished = (...ids: string[]) => room({ furniture: ids.map(piece) });
const NONE: StoredRoomCopies = { changed: [], removed: [] };
const copyOf = (roomId: string, config: RoomMapConfig, left = config): StoredChangedRoom => ({ roomId, config, at: 1, left: roomVersion(left) });
const removedRoom = (id: string, patch: Partial<StoredRemovedRoom> = {}): StoredRemovedRoom => ({ id, place: 0, at: 1, config: furnished(id), ...patch });
const strip = (stripId: string, portName: string | undefined, patch: Partial<UsbStripPlacement> = {}): UsbStripPlacement => ({
  stripId, startX: 1, startY: 0, endX: 3, endY: 0, ledCount: 60, ...(portName ? { portName } : {}), ...patch,
});
const saved = (id: string, portName: string): SavedStrip => ({ id, transport: { kind: "serial", portName } }) as SavedStrip;
const never = () => {
  throw new Error("no id was to be made");
};

describe("the copy of a room", () => {
  const [was, first, second, mine] = [furnished("a"), furnished("a", "out"), furnished("a", "out", "out-2"), furnished("a", "out", "mine")];
  const copy = { config: was, at: 5, left: roomVersion(first) };

  it("is of before the first change from outside, and stays that through more of them", () => {
    expect(copyAfterOutside(undefined, was, first, 5)).toEqual(copy);
    expect(copyAfterOutside(copy, first, second, 9)).toEqual({ ...copy, left: roomVersion(second) });
  });

  it("is none once the room is as it was, and the next change starts from there", () => {
    expect(copyAfterOutside(copy, first, was, 9)).toBeUndefined();
    expect(copyOfNow(copy, was)).toBeUndefined();
    expect(copyOfNow(copy, mine)).toBe(copy);
    expect(copyAfterOutside(copy, was, second, 9)).toEqual({ config: was, at: 9, left: roomVersion(second) });
  });
});

describe("the strips of a room that is put back", () => {
  const laid = { startX: 0.4, ledsPerMeter: 60 };
  const back = (now: UsbStripPlacement, copy: UsbStripPlacement) => putBackKept(room({ usbStrips: [now] }), room({ usbStrips: [copy] })).usbStrips[0];

  it("are of the lights they are of by now, in the places the copy has", () => {
    const now = strip("s", "COM9", { lightId: "desk", ledCount: 90 });
    expect(back(now, strip("s", "COM3", laid))).toEqual({ ...strip("s", "COM9", laid), lightId: "desk", ledCount: 90 });
    // The id alone is news: the count is the copy's.
    const same = strip("s", "COM9", { ...laid, ledCount: 30 });
    expect(back(now, same)).toEqual({ ...same, lightId: "desk" });
    // An older build moved it, which kept the id.
    const older = strip("s", "COM9", laid);
    expect(back(strip("s", "COM9"), { ...older, lightId: "desk" })).toEqual({ ...older, lightId: "desk" });
  });
});

describe("a room removed from outside", () => {
  const layouts: StoredRoomLayouts = {
    activeId: "a",
    rooms: [{ id: "a" }, { id: "b", config: furnished("b-sofa") }, { id: "c", name: "Salon", config: furnished("c-sofa") }],
  };
  const now = (copies = NONE, list = layouts) => ({ layouts: list, open: furnished("a-sofa"), copies });

  it("is kept aside whole with its own copy, and comes back to its place and name without being opened", () => {
    const own = copyOf("b", furnished("b-before"), furnished("b-sofa"));
    const gone = setRoomAside(now({ changed: [own], removed: [] }), "b", 7, [], never, t);
    if (typeof gone === "string") throw new Error(gone);
    expect(gone.roomMap.furniture).toEqual([piece("a-sofa")]);
    expect(gone.roomLayouts.rooms.map((one) => one.id)).toEqual(["a", "c"]);
    const { roomId: _id, ...before } = own;
    expect(gone.roomCopies).toEqual({ changed: [], removed: [{ id: "b", number: { of: "room", n: 2 }, place: 1, at: 7, config: furnished("b-sofa"), before }] });
    expect(removedRoomName(gone.roomCopies.removed[0]!, t)).toBe("Room 2");

    const back = takeRoomIn({ ...now(gone.roomCopies), layouts: gone.roomLayouts }, "b", never, t);
    if (typeof back === "string") throw new Error(back);
    expect(back.roomLayouts).toEqual(layouts);
    expect(back.roomCopies).toEqual({ changed: [own], removed: [] });
  });

  it("is refused as the last one, as one that is gone, and as the seventh", () => {
    const six = { changed: [], removed: Array.from({ length: REMOVED_ROOMS_MAX }, (_, i) => removedRoom(`r${i}`)) };
    expect(setRoomAside(now(six), "b", 7, [], never, t)).toBe("full");
    expect(setRoomAside(now(six), "nowhere", 7, [], never, t)).toBe("gone");
    expect(setRoomAside(now(NONE, { activeId: "a", rooms: [{ id: "a" }] }), "a", 7, [], never, t)).toBe("last");
  });
});

describe("a room put back", () => {
  const plan = { id: "plan", path: "C:/data/room-map-backgrounds/plan.png", label: "Plan", offsetX: 1, offsetY: 2, scale: 1.5 };

  it("has its floor plan, and its strips where they lay, on the ports they have by now", () => {
    const copy = room({ imageLayers: [plan], usbStrips: [strip("s1", "COM3", { endX: 2.5, corners: [{ x: 2, y: 1 }] }), strip("s2", undefined, { startY: 3, endY: 3 })] });
    const current = room({ usbStrips: [strip("s1", "COM7", { ledCount: 90 }), strip("s2", "COM4", { ledCount: 30 })] });
    const back = putBackOpen(current, copy, [saved("one", "COM7"), saved("two", "COM4")], never);
    expect(back.imageLayers).toEqual([plan]);
    expect(back.usbStrips).toMatchObject([
      { stripId: "s1", portName: "COM7", ledCount: 90, endX: 2.5, corners: [{ x: 2, y: 1 }] },
      { stripId: "s2", portName: "COM4", ledCount: 30, startY: 3, endY: 3 },
    ]);
    expect(putBackKept(current, copy).usbStrips.map((one) => one.portName)).toEqual(["COM7", "COM4"]);
  });
});

describe("damaged copies", () => {
  it("cost only themselves", () => {
    const good = copyOf("a", furnished("a"));
    const read = normalizeRoomCopies({
      changed: [null, good, { roomId: "b" }, { ...good, config: furnished("twice") }, { config: room() }, { roomId: "c", config: { furniture: "x", dimensions: room().dimensions } }],
      removed: [
        "x",
        { id: "r", config: { ...furnished("r"), hueChannels: [null, 3] }, before: { config: 7 }, place: "first", at: "noon", name: 5, number: { n: 0 } },
        { config: room() },
        { id: "r", config: room() },
        { id: "gone", config: null },
      ],
      by: "a newer build",
    });
    expect(read.changed).toEqual([good, { roomId: "c", config: { ...room(), furniture: [] }, at: 0, left: "" }]);
    expect(read.removed.map(({ id, place, at, ...rest }) => [id, place, at, Object.keys(rest)])).toEqual([
      ["r", Number.MAX_SAFE_INTEGER, 0, ["config"]],
      ["removed-2", Number.MAX_SAFE_INTEGER, 0, ["config"]],
      ["r-3", Number.MAX_SAFE_INTEGER, 0, ["config"]],
    ]);
    expect(read.removed[0]!.config).toEqual(furnished("r"));
    expect(read).toHaveProperty("by", "a newer build");
    for (const nothing of [undefined, null, 3, "x", [], { changed: {}, removed: 4 }]) expect(normalizeRoomCopies(nothing)).toEqual(NONE);
  });
});

describe("roomCopies.parity.json", () => {
  // Rust finds the floor plans to keep in this very file (`background.rs`): under other names it would delete them.
  it("is what a changed room and a removed one leave", () => {
    const withPlan = (name: string) => ({ dimensions: {}, imageLayers: [{ id: "i", path: `/app/room-map-backgrounds/${name}.png` }] }) as unknown as RoomMapConfig;
    const now = furnished("out");
    const copies = withCopy(withCopy(NONE, "b", copyAfterOutside(undefined, withPlan("before"), now, 1)), "c", copyAfterOutside(undefined, withPlan("changed"), now, 1));
    const layouts = { activeId: "c", rooms: [{ id: "c" }, { id: "b", name: "Salon", config: withPlan("removed") }] };
    const gone = setRoomAside({ layouts, open: now, copies }, "b", 2, [], never, t);
    if (typeof gone === "string") throw new Error(gone);
    const asStored = JSON.stringify(gone.roomCopies).split(roomVersion(now)).join("LEFT");
    expect(JSON.parse(asStored)).toEqual(parity.roomCopies);
  });
});

