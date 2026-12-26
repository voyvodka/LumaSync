import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { file, put } from "@/test/storedFile";
// Before the first reset, or the store would keep a file of its own.
import "@/features/persistence/shellStore";

import { addRoom, renameRoom, switchRoom } from "../../model/roomLayouts";
import type { RoomMap, RoomMapView } from "../roomWriter";

vi.mock("@/features/persistence/shellStore", async () => ({ shellStore: (await import("@/test/storedFile")).shellStore }));

const piece = (id: string) => ({ id, type: "sofa" as const, x: 1, y: 2, width: 2, height: 1 });
const room = (...ids: string[]): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, furniture: ids.map(piece) });
const idsIn = (config: RoomMapConfig | undefined) => config?.furniture.map((one) => one.id);
const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

let app: typeof import("../roomWriter");
let close = () => {};
let view: RoomMapView;
async function openMap(): Promise<RoomMap> {
  const map = app.createRoomMap();
  close = map.open((next) => (view = next));
  await settle();
  view = map.view();
  return map;
}
const soon = () => Date.now() + 60_000;
const open = (id: string, until = soon()) => app.openFromOutside({ until, change: ({ layouts, open: now }, strips) => switchRoom(layouts, now, id, strips, () => "new") });

beforeEach(async () => {
  put({ roomMap: room("a-sofa"), roomLayouts: { activeId: "a", rooms: [{ id: "a" }, { id: "b", config: room("b-sofa") }] }, ledStrips: [], lastSection: "lights" });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.resetModules();
  app = await import("../roomWriter");
});
afterEach(async () => {
  file.full = false;
  close();
  close = () => {};
  await settle();
  vi.restoreAllMocks();
});

describe("the rooms read from outside", () => {
  it("are those on file, and reading them writes nothing", async () => {
    const read = await app.readRoomsNow();
    expect(read?.rooms.layouts.activeId).toBe("a");
    expect(idsIn(read?.rooms.open)).toEqual(["a-sofa"]);
    expect(read?.stored.lastSection).toBe("lights");
    expect(file.writes).toBe(0);
  });

  it("have what is on screen in the open one, saved or not", async () => {
    const map = await openMap();
    file.full = true;
    map.apply("a", (now) => ({ furniture: [...now.furniture, piece("mine")] }));
    expect(idsIn((await app.readRoomsNow())?.rooms.open)).toEqual(["a-sofa", "mine"]);
    await settle();
    expect(idsIn((await app.readRoomsNow())?.rooms.open)).toEqual(["a-sofa", "mine"]);
    expect(file.writes).toBe(0);
  });
});

describe.each([["with the map open", true], ["with the map closed", false]])("the list changed from outside, %s", (_how, isOpen) => {
  let map: RoomMap | null;
  beforeEach(async () => {
    map = isOpen ? await openMap() : null;
  });

  it("opens another room, on screen too", async () => {
    expect(await open("b")).toBe("opened");
    await settle();
    expect(file.state.roomLayouts?.activeId).toBe("b");
    expect(idsIn(file.state.roomMap)).toEqual(["b-sofa"]);
    if (map) expect(idsIn(view.map.config)).toEqual(["b-sofa"]);
    expect(idsIn(file.state.roomLayouts?.rooms.find(({ id }) => id === "a")?.config)).toEqual(["a-sofa"]);
  });

  it("adds a room and opens it in one write", async () => {
    const said = await app.openFromOutside({ until: soon(), change: ({ layouts, open: now }) => addRoom(layouts, now, { id: "c", name: "New", config: room("c-sofa") }) });
    expect(said).toBe("opened");
    expect(file.writes).toBe(1);
    expect(file.state.roomLayouts).toMatchObject({ activeId: "c", rooms: [{ id: "a" }, { id: "b" }, { id: "c", name: "New" }] });
    expect(idsIn(file.state.roomMap)).toEqual(["c-sofa"]);
  });

  it("names a room and leaves the open one open", async () => {
    expect(await app.editListFromOutside({ until: soon(), edit: ({ layouts }) => renameRoom(layouts, "b", "Study") })).toBe("written");
    expect(file.state.roomLayouts).toMatchObject({ activeId: "a", rooms: [{ id: "a" }, { id: "b", name: "Study" }] });
    if (map) expect(view.layouts?.rooms[1]?.name).toBe("Study");
  });

  it("writes nothing for a change that is not to be made, is late, or finds the disk full", async () => {
    expect(await app.openFromOutside({ until: soon(), change: () => null })).toBe("refused");
    expect(await app.editListFromOutside({ until: soon(), edit: () => null })).toBe("refused");
    expect(await open("b", Date.now() - 1)).toBe("late");
    expect(await app.editListFromOutside({ until: Date.now() - 1, edit: ({ layouts }) => layouts })).toBe("late");
    file.full = true;
    expect(await open("b")).toBe("failed");
    expect(await app.editListFromOutside({ until: soon(), edit: ({ layouts }) => renameRoom(layouts, "b", "Study") })).toBe("failed");
    expect(file.writes).toBe(0);
    if (map) expect(view.map.roomId).toBe("a");
  });
});

describe("a room put back from outside", () => {
  it.each([true, false])("asks whether it is still the room that was seen, with the map open: %s", async (isOpen) => {
    if (isOpen) await openMap();
    await app.writeFromOutside({ roomId: "a", until: soon(), edit: () => ({ furniture: [] }) });
    expect(await app.putRoomBack({ roomId: "a", allow: () => false })).toBe("refused");
    expect(idsIn(file.state.roomMap)).toEqual([]);
    expect(await app.putRoomBack({ roomId: "a", allow: (now) => now.furniture.length === 0 })).toBe("back");
    expect(idsIn(file.state.roomMap)).toEqual(["a-sofa"]);
  });
});

describe("while the user holds something", () => {
  it("no other room opens and the list stays, until they let go", async () => {
    const map = await openMap();
    map.apply("a", (now) => ({ furniture: now.furniture.map((one) => ({ ...one, x: 1.5 })) }), { gesture: "drag" });
    const done: string[] = [];
    void open("b").then((said) => done.push(said));
    void app.editListFromOutside({ until: soon(), edit: ({ layouts }) => renameRoom(layouts, "b", "Study") }).then((said) => done.push(said));
    await settle();
    expect(done).toEqual([]);
    expect(view.map.roomId).toBe("a");
    await vi.waitFor(() => expect(done).toHaveLength(2), { timeout: 5000 });
    expect(file.state.roomLayouts?.activeId).toBe("b");
    expect(file.state.roomLayouts?.rooms.find(({ id }) => id === "a")?.config?.furniture[0]?.x).toBe(1.5);
  });
});
