/**
 * Several rooms from the screen down to the file: the real editor, dock, drawer, list and state, with only
 * the 3D room, the Tauri boundary and the file itself stood in for.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { lightsStore } from "@/features/lights/state/lightsStore";
import { lightsNow } from "@/test/lights";

import { ROOM_LAYOUTS_MAX, type StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";
import { asRustReads } from "@/test/illFormedText";

import { ROOM_TEMPLATES } from "../../model/roomTemplates";
import { PREVIEW_INTENT_MS } from "../dock/TemplatesPopover";
import { __resetEditStage } from "../RoomMapEditor";
import { __preloadFacesForTests, RoomMapSurface } from "../RoomMapSurface";

vi.mock("react-i18next", () => {
  // One for good, as i18next's is: the drawer lays its rooms out again for a new one.
  const t = (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join("|")}` : key);
  return { useTranslation: () => ({ t }) };
});
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: async () => () => {} }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn<() => Promise<null>>().mockResolvedValue(null) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn<() => Promise<null>>().mockResolvedValue(null) }));
const file = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  writes: 0,
  gate: null as Promise<void> | null,
  fail: false,
}));
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    onSaved: () => () => {},
    load: async () => structuredClone(file.state),
    save: async () => {},
    update: async (fn: (current: Record<string, unknown>) => Record<string, unknown> | null) => {
      if (file.gate) await file.gate;
      const partial = fn(structuredClone(file.state));
      if (partial === null) return file.state;
      if (file.fail) throw new Error("disk full");
      file.writes += 1;
      file.state = { ...file.state, ...asRustReads(partial) };
      return file.state;
    },
  },
}));

const room3d = vi.hoisted(() => ({ config: null as RoomMapConfig | null, morphs: [] as (number | undefined)[] }));
vi.mock("@/features/room-view/ui/RoomView3DHost", () => ({
  RoomView3DHost: ({ config, morphKey }: { config: RoomMapConfig; morphKey?: number }) => {
    room3d.config = config;
    if (room3d.morphs[room3d.morphs.length - 1] !== morphKey) room3d.morphs.push(morphKey);
    return <div data-testid="room-view-3d" />;
  },
}));

const onDisk = () => file.state as unknown as Pick<ShellState, "roomMap" | "roomLayouts">;
const template = (id: string) => ROOM_TEMPLATES.find((one) => one.id === id)!.config();
const BED = { id: "mine", type: "bed" as const, x: 1, y: 1, width: 1.6, height: 2, label: "My bed" };
const WORKED: RoomMapConfig = { ...DEFAULT_ROOM_MAP, furniture: [BED] };

const flush = () =>
  act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
const click = async (element: HTMLElement) => {
  await act(async () => fireEvent.click(element));
  await flush();
};
const said = () => screen.getByTestId("room-said").textContent;
const names = () => (onDisk().roomLayouts?.rooms ?? []).map((room) => room.id);
const face = (name: "view" | "edit") => screen.getByRole("radio", { name: `roomMap:face.${name}` });
const pieces = () => room3d.config?.furniture.map((piece) => piece.id);

async function open(state: Partial<ShellState>, edit = true) {
  file.state = state as Record<string, unknown>;
  const view = render(<RoomMapSurface />);
  await flush();
  if (edit) await click(face("edit"));
  return view;
}
/** The drawer over the room, as it is once its cards are there. */
async function drawer() {
  await click(screen.getByTestId("palette-templates"));
  return screen.getByTestId("templates-cards");
}
const SIDES = ["room-width", "room-depth"];
const card = (id: string) => screen.getByTestId(`template-${id}`);
const keys = (root: Element, key: string, options: Record<string, unknown> = {}) => act(async () => void fireEvent.keyDown(root, { key, code: `Key${key.toUpperCase()}`, ...options }));

beforeAll(async () => {
  __preloadFacesForTests();
  await Promise.all([import("../dock/TemplatesPopover"), import("../dock/RoomPanel"), import("../TemplateSelector")]);
  await vi.dynamicImportSettled();
});
beforeEach(() => {
  lightsStore.ingest(lightsNow());
  file.writes = 0;
  file.gate = null;
  file.fail = false;
  room3d.morphs = [];
  __resetEditStage();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a template over a room worked on", () => {
  it("opens beside it, says which one is kept, and names the open one in both faces", async () => {
    await open({ roomMap: WORKED });
    expect(screen.getByTestId("room-picker")).toHaveTextContent("roomMap:rooms.defaultName 1");
    await drawer();
    await click(card("bedroom"));
    expect(file.writes).toBe(1);
    expect(onDisk().roomLayouts?.rooms[0]?.config?.furniture).toEqual([BED]);
    expect(said()).toBe("roomMap:rooms.opened roomMap:templates.bedroom.name|roomMap:rooms.defaultName 1");
    expect(screen.getByTestId("room-notice")).toHaveTextContent("roomMap:rooms.back");
    expect(screen.getByTestId("room-picker")).toHaveTextContent("roomMap:templates.bedroom.name");
    await click(face("view"));
    expect(screen.getByTestId("room-picker")).toHaveTextContent("roomMap:templates.bedroom.name");
    // Another face, another moment: the list is the way back from here.
    expect(said()).toBe("");
  });

  it("writes nothing for a preview, and shows the room being left again only when the write failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await open({ roomMap: WORKED });
    await drawer();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.pointerMove(card("bedroom"));
    await act(async () => void vi.advanceTimersByTime(PREVIEW_INTENT_MS));
    const previewed = pieces();
    expect(previewed).not.toEqual(["mine"]);
    expect(file.writes).toBe(0);
    vi.useRealTimers();

    let release = () => {};
    file.gate = new Promise((resolve) => (release = resolve));
    file.fail = true;
    await click(card("bedroom"));
    expect(pieces()).toEqual(previewed);
    expect(screen.getByTestId("room-map-stage")).toHaveAttribute("data-previewing");
    for (const side of SIDES) expect(screen.getByTestId(side)).toBeDisabled();
    file.gate = null;
    release();
    await flush();
    expect(pieces()).toEqual(["mine"]);
    expect(screen.getByTestId("room-map-stage")).not.toHaveAttribute("data-previewing");
    for (const side of SIDES) expect(screen.getByTestId(side)).toBeEnabled();
    expect(said()).toBe("roomMap:rooms.openFailed");
    expect(onDisk()).toEqual({ roomMap: WORKED });

    file.fail = false;
    await click(screen.getByRole("button", { name: "roomMap:persistRetry" }));
    expect(pieces()).toEqual(previewed);
    expect(names()).toHaveLength(2);
  });

  it("hands the 3D room the very room it previewed", async () => {
    await open({ roomMap: WORKED });
    await drawer();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.pointerMove(card("bedroom"));
    await act(async () => void vi.advanceTimersByTime(PREVIEW_INTENT_MS));
    vi.useRealTimers();
    const shown = room3d.config!;
    await click(card("bedroom"));
    const differs = (Object.keys(shown) as (keyof RoomMapConfig)[]).filter((key) => room3d.config![key] !== shown[key]);
    expect(differs).toEqual([]);
  });

  it.each([
    ["the line's press", async () => click(screen.getByRole("button", { name: "roomMap:rooms.back" }))],
    ["the Undo button", async () => click(screen.getByRole("button", { name: "roomMap:toolbar.undo" }))],
    ["Ctrl+Z", async () => keys(document.querySelector(".lm-room-editor")!, "z", { ctrlKey: true })],
  ])("is taken back whole by %s", async (_how, back) => {
    await open({ roomMap: WORKED });
    await drawer();
    await click(card("bedroom"));
    await back();
    await flush();
    expect(onDisk().roomMap).toEqual(WORKED);
    expect(names()).toEqual(["room-1"]);
    expect(pieces()).toEqual(["mine"]);
    expect(said()).toBe("");
    expect(screen.getByTestId("room-picker")).toHaveTextContent("roomMap:rooms.defaultName 1");
    expect(screen.getByRole("button", { name: "roomMap:toolbar.undo" })).toHaveAttribute("aria-disabled", "true");
  });

  it("is refused in a full list before the press, with the reason in the drawer", async () => {
    const rooms = Array.from({ length: ROOM_LAYOUTS_MAX }, (_, i) => ({ id: `r${i}`, ...(i === 0 ? {} : { config: DEFAULT_ROOM_MAP }) }));
    await open({ roomMap: WORKED, roomLayouts: { activeId: "r0", rooms } });
    await drawer();
    expect(screen.getByTestId("templates-full")).toBeInTheDocument();
    await click(card("bedroom"));
    expect(file.writes).toBe(0);
    expect(pieces()).toEqual(["mine"]);
  });
});

describe("a template over a room nothing was done to", () => {
  it("takes its place with one line and one undo step, under the name it is said by", async () => {
    await open({ roomMap: template("bedroom") });
    await drawer();
    await click(card("ldesk"));
    expect(said()).toBe("roomMap:rooms.replaced roomMap:templates.ldesk.name");
    expect(onDisk().roomLayouts).toBeUndefined();
    expect(screen.getByTestId("room-picker")).toHaveTextContent("roomMap:templates.ldesk.name");
    await click(screen.getByRole("button", { name: "roomMap:rooms.undo" }));
    expect(onDisk().roomMap?.laidOut).toEqual({ template: "bedroom" });
    expect(said()).toBe("");
  });
});

describe("a blank room", () => {
  const firstScreen = () => screen.queryByText("roomMap:templates.title");

  it("from the drawer stays open once the old room is deleted, and when the tab is opened again", async () => {
    const view = await open({ roomMap: WORKED });
    await drawer();
    await click(card("empty"));
    expect(screen.getByTestId("room-picker")).toHaveTextContent("roomMap:rooms.defaultName 2");
    await click(screen.getByTestId("room-picker"));
    await click(screen.getByTestId("room-remove-room-1"));
    await click(screen.getByTestId("room-remove-room-1"));
    expect(names()).toHaveLength(1);
    expect(firstScreen()).toBeNull();
    expect(screen.getByTestId("room-picker-list")).toBeInTheDocument();
    await act(async () => void fireEvent.keyDown(document.body, { key: "Escape" }));
    expect(screen.getByTestId("room-picker")).toHaveTextContent("roomMap:rooms.defaultName 2");
    expect(screen.getByTestId("room-picker")).toHaveFocus();

    view.unmount();
    await open(onDisk(), false);
    expect(firstScreen()).toBeNull();
    expect(face("view")).toBeInTheDocument();
  });

  it("from the first screen opens in Edit, and is there when the tab is opened again", async () => {
    const view = await open({}, false);
    expect(firstScreen()).toBeInTheDocument();
    await click(screen.getByRole("button", { name: "roomMap:templates.empty.name" }));
    expect(firstScreen()).toBeNull();
    expect(face("edit")).toHaveAttribute("aria-checked", "true");
    expect(said()).toBe("roomMap:rooms.replaced roomMap:rooms.defaultName 1");
    view.unmount();
    await open(onDisk(), false);
    expect(firstScreen()).toBeNull();
  });

  it("is still replaced by the first real pick, leaving one room", async () => {
    await open({}, false);
    await click(screen.getByRole("button", { name: "roomMap:templates.empty.name" }));
    await drawer();
    await click(card("bedroom"));
    expect(onDisk().roomLayouts).toBeUndefined();
    expect(onDisk().roomMap?.laidOut).toEqual({ template: "bedroom" });
  });
});

describe("the list", () => {
  const two: StoredRoomLayouts = { activeId: "a", rooms: [{ id: "a", name: "Salon" }, { id: "b", config: { ...DEFAULT_ROOM_MAP, ...template("ldesk") } }] };

  it("opens another room in either face, once each, and asks the 3D room to move over", async () => {
    await open({ roomMap: WORKED, roomLayouts: two }, false);
    const before = room3d.morphs.length;
    await click(screen.getByTestId("room-picker"));
    await click(screen.getByTestId("room-switch-b"));
    expect(file.writes).toBe(1);
    expect(room3d.morphs).toHaveLength(before + 1);
    expect(screen.getByTestId("room-picker")).toHaveTextContent("roomMap:templates.ldesk.name");
    expect(onDisk().roomLayouts?.rooms.find((room) => room.id === "a")?.config?.furniture).toEqual([BED]);
  });

  it("lays a new room out from a template whatever is open, and keeps the open one", async () => {
    await open({ roomMap: template("bedroom"), roomLayouts: two }, false);
    await click(screen.getByTestId("room-picker"));
    await click(screen.getByTestId("room-from-template"));
    await click(within(screen.getByTestId("templates-cards")).getByTestId("template-studio"));
    expect(names()).toHaveLength(3);
    expect(onDisk().roomMap?.laidOut).toEqual({ template: "studio" });
    expect(said()).toBe("roomMap:rooms.opened roomMap:templates.studio.name|Salon");
  });

  it("deletes the open room and opens its neighbour", async () => {
    await open({ roomMap: WORKED, roomLayouts: two });
    await click(screen.getByTestId("room-picker"));
    await click(screen.getByTestId("room-remove-a"));
    await click(screen.getByTestId("room-remove-a"));
    expect(names()).toEqual(["b"]);
    expect(onDisk().roomMap?.laidOut).toEqual({ template: "ldesk" });
  });
});

describe("while the line says how to go back", () => {
  const two: StoredRoomLayouts = { activeId: "a", rooms: [{ id: "a", name: "Salon" }, { id: "b", config: { ...DEFAULT_ROOM_MAP, ...template("ldesk") } }] };
  const undoKeys = async () => {
    await keys(document.activeElement ?? document.body, "z", { ctrlKey: true });
    await flush();
  };
  const fromList = async (id: string) => {
    await click(screen.getByTestId("room-picker"));
    await click(screen.getByTestId("room-from-template"));
    await click(within(screen.getByTestId("templates-cards")).getByTestId(`template-${id}`));
  };
  const copy = async () => {
    await click(screen.getByTestId("room-picker"));
    await click(screen.getByTestId("room-copy"));
  };

  it.each([
    ["Edit", "a template from the list", true, () => fromList("gaming")],
    ["Edit", "a copy from the list", true, copy],
    ["View", "a template from the list", false, () => fromList("gaming")],
    ["View", "a copy from the list", false, copy],
  ])("Ctrl+Z does the same in %s after %s, wherever the keys are", async (_face, _way, edit, make) => {
    await open({ roomMap: WORKED, roomLayouts: two }, edit);
    await make();
    expect(names()).toHaveLength(3);
    await undoKeys();
    expect(names()).toEqual(["a", "b"]);
    expect(onDisk().roomMap).toEqual(WORKED);
    expect(said()).toBe("");
  });

  it("Ctrl+Z is the key that prints Z, as on a German keyboard", async () => {
    await open({ roomMap: WORKED, roomLayouts: two }, false);
    await fromList("gaming");
    await keys(document.body, "y", { code: "KeyZ", ctrlKey: true });
    await flush();
    expect(names()).toHaveLength(3);
    await keys(document.body, "z", { code: "KeyY", ctrlKey: true });
    await flush();
    expect(names()).toEqual(["a", "b"]);
  });

  it("Ctrl+Z is a field's own, and waits while a list is over the room", async () => {
    await open({ roomMap: WORKED, roomLayouts: two }, false);
    await fromList("gaming");
    await click(screen.getByTestId("room-picker"));
    await undoKeys();
    await keys(document.body, "z", { ctrlKey: true });
    await click(screen.getByTestId("room-rename-a"));
    await undoKeys();
    expect(names()).toHaveLength(3);
  });

  it("goes back to the face a blank room was picked in", async () => {
    await open({ roomMap: WORKED, roomLayouts: two }, false);
    await fromList("empty");
    expect(face("edit")).toHaveAttribute("aria-checked", "true");
    await click(screen.getByRole("button", { name: "roomMap:rooms.back" }));
    expect(onDisk().roomMap).toEqual(WORKED);
    expect(face("view")).toHaveAttribute("aria-checked", "true");
    expect(document.activeElement).not.toBe(document.body);
  });

  it("leaves the face alone when the old room is opened from the list, or was left from Edit", async () => {
    await open({ roomMap: WORKED, roomLayouts: two }, false);
    await fromList("empty");
    await click(screen.getByTestId("room-picker"));
    await click(screen.getByTestId("room-switch-a"));
    expect(face("edit")).toHaveAttribute("aria-checked", "true");
    await fromList("empty");
    await click(screen.getByRole("button", { name: "roomMap:rooms.back" }));
    expect(face("edit")).toHaveAttribute("aria-checked", "true");
  });

  it("says which room is open again", async () => {
    await open({ roomMap: WORKED });
    await drawer();
    await click(card("bedroom"));
    const region = screen.getByTestId("room-opened");
    expect(region).toBeEmptyDOMElement();
    await click(screen.getByRole("button", { name: "roomMap:rooms.back" }));
    expect(screen.getByTestId("room-picker")).toHaveTextContent("roomMap:rooms.defaultName 1");
    expect(screen.getByTestId("room-opened")).toBe(region);
    expect(region).toHaveTextContent("roomMap:rooms.trigger roomMap:rooms.defaultName 1");
  });
});

describe("the first pick taken back", () => {
  const cards = () => screen.queryByText("roomMap:templates.title");
  const pick = async () => {
    const view = await open({}, false);
    await click(screen.getByRole("button", { name: "roomMap:templates.bedroom.name" }));
    return view;
  };

  it("opened in Edit, in 3D, with the size to type beside the keys and not under them", async () => {
    await pick();
    expect(face("edit")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("room-edit-stage-room")).toHaveAttribute("aria-checked", "true");
    expect(pieces()).toContain("bed-1");
    expect(screen.getByTestId("room-width")).toHaveValue("4.00");
    // A stray key must not change the size.
    expect(document.activeElement).toHaveClass("lm-room-editor");
  });

  it("opens in View on the next visit", async () => {
    const view = await pick();
    view.unmount();
    await open(onDisk(), false);
    expect(face("view")).toHaveAttribute("aria-checked", "true");
  });

  it.each([
    ["the line's press", async () => click(screen.getByRole("button", { name: "roomMap:rooms.undo" }))],
    ["Ctrl+Z", async () => keys(document.activeElement ?? document.body, "z", { ctrlKey: true })],
    ["the bar's Undo", async () => click(screen.getByRole("button", { name: "roomMap:toolbar.undo" }))],
  ])("by %s while the line offers it shows the cards again, for another one", async (_how, back) => {
    await pick();
    await back();
    await flush();
    expect(cards()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "roomMap:templates.tv55.name" })).toHaveFocus();
    await click(screen.getByRole("button", { name: "roomMap:templates.gaming.name" }));
    expect(cards()).toBeNull();
    expect(onDisk().roomMap?.laidOut).toEqual({ template: "gaming" });
    expect(onDisk().roomLayouts).toBeUndefined();
  });

  it("once the line is gone keeps the editor, whose Redo brings it again", async () => {
    await pick();
    await click(face("view"));
    await click(face("edit"));
    await click(screen.getByRole("button", { name: "roomMap:toolbar.undo" }));
    expect(cards()).toBeNull();
    await click(face("view"));
    expect(cards()).toBeNull();
    await click(face("edit"));
    await click(screen.getByRole("button", { name: "roomMap:toolbar.redo" }));
    expect(onDisk().roomMap?.laidOut).toEqual({ template: "bedroom" });
  });
});

describe("a name typed in the list and left by the next press", () => {
  const two: StoredRoomLayouts = { activeId: "a", rooms: [{ id: "a", name: "Salon" }, { id: "b", config: { ...DEFAULT_ROOM_MAP, ...template("ldesk") } }] };

  it.each<[string, string, () => void]>([
    ["another room", "room-switch-b", () => expect(onDisk().roomLayouts?.activeId).toBe("b")],
    ["the copy", "room-copy", () => expect(names()).toHaveLength(3)],
    ["the templates", "room-from-template", () => expect(screen.getByTestId("templates-cards")).toBeInTheDocument()],
  ])("is saved, and the press on %s counts", async (_what, id, after) => {
    await open({ roomMap: WORKED, roomLayouts: two }, false);
    await click(screen.getByTestId("room-picker"));
    await click(screen.getByTestId("room-rename-a"));
    const field = screen.getByTestId("room-name-input-a");
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "Ofis" } });
    let release = () => {};
    file.gate = new Promise((resolve) => (release = resolve));
    act(() => screen.getByTestId(id).focus());
    expect(screen.getByTestId(id)).toHaveFocus();
    await click(screen.getByTestId(id));
    file.gate = null;
    release();
    await flush();
    expect(onDisk().roomLayouts?.rooms[0]?.name).toBe("Ofis");
    after();
  });

  it("arms the bin of another room too", async () => {
    await open({ roomMap: WORKED, roomLayouts: two }, false);
    await click(screen.getByTestId("room-picker"));
    await click(screen.getByTestId("room-rename-a"));
    fireEvent.change(screen.getByTestId("room-name-input-a"), { target: { value: "Ofis" } });
    let release = () => {};
    file.gate = new Promise((resolve) => (release = resolve));
    fireEvent.blur(screen.getByTestId("room-name-input-a"));
    await click(screen.getByTestId("room-remove-b"));
    await click(screen.getByTestId("room-remove-b"));
    file.gate = null;
    release();
    await flush();
    expect(onDisk().roomLayouts?.rooms.map((room) => [room.id, room.name])).toEqual([["a", "Ofis"]]);
  });
});

describe("a copy of the only room", () => {
  it("is open and named, and Undo takes it away again", async () => {
    await open({ roomMap: WORKED });
    await click(screen.getByTestId("room-picker"));
    await click(screen.getByTestId("room-copy"));
    expect(names()).toHaveLength(2);
    expect(screen.getByTestId("room-picker")).toHaveTextContent("roomMap:rooms.defaultName 2");
    await keys(document.querySelector(".lm-room-editor")!, "z", { ctrlKey: true });
    await flush();
    expect(names()).toEqual(["room-1"]);
    expect(onDisk().roomMap).toEqual(WORKED);
  });
});
