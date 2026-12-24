/**
 * Several rooms from the screen down to the file: the real editor, dock, drawer, list and state, with only
 * the 3D room, the Tauri boundary and the file itself stood in for.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ROOM_LAYOUTS_MAX, type StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";

import { ROOM_TEMPLATES } from "../../model/roomTemplates";
import { PREVIEW_INTENT_MS } from "../dock/TemplatesPopover";
import { __resetEditStage } from "../RoomMapEditor";
import { __preloadFacesForTests, RoomMapSurface } from "../RoomMapSurface";

vi.mock("react-i18next", () => {
  // One for good, as i18next's is: the drawer lays its rooms out again for a new one.
  const t = (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join("|")}` : key);
  return { useTranslation: () => ({ t }) };
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn<() => Promise<null>>().mockResolvedValue(null) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn<() => Promise<null>>().mockResolvedValue(null) }));
vi.mock("@/features/device/state/localOutputsStore", () => ({
  useLocalOutputs: <S,>(select: (state: { snapshot: null }) => S) => select({ snapshot: null }),
}));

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
      file.state = { ...file.state, ...(JSON.parse(JSON.stringify(partial)) as Record<string, unknown>) };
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
const card = (id: string) => screen.getByTestId(`template-${id}`);
const keys = (root: Element, key: string, options: Record<string, unknown> = {}) => act(async () => void fireEvent.keyDown(root, { key, code: `Key${key.toUpperCase()}`, ...options }));

beforeAll(async () => {
  __preloadFacesForTests();
  await Promise.all([import("../dock/TemplatesPopover"), import("../dock/RoomPanel"), import("../TemplateSelector")]);
  await vi.dynamicImportSettled();
});
beforeEach(() => {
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
    expect(screen.queryByTestId("room-picker")).toBeNull();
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
    file.gate = null;
    release();
    await flush();
    expect(pieces()).toEqual(["mine"]);
    expect(screen.getByTestId("room-map-stage")).not.toHaveAttribute("data-previewing");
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
    expect(screen.queryByTestId("room-picker")).toBeNull();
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
  it("takes its place with one line and one undo step, and no name appears", async () => {
    await open({ roomMap: template("bedroom") });
    await drawer();
    await click(card("ldesk"));
    expect(said()).toBe("roomMap:rooms.replaced roomMap:templates.ldesk.name");
    expect(onDisk().roomLayouts).toBeUndefined();
    expect(screen.queryByTestId("room-picker")).toBeNull();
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
    // The name stays while its list is up, and goes with it.
    expect(screen.getByTestId("room-picker-list")).toBeInTheDocument();
    await act(async () => void fireEvent.keyDown(document.body, { key: "Escape" }));
    expect(screen.queryByTestId("room-picker")).toBeNull();
    expect(face("edit")).toHaveFocus();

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
    expect(said()).toBe("roomMap:rooms.replaced roomMap:templates.empty.name");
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

describe("a copy from the room's panel", () => {
  it("is open and named, and Undo takes it away again", async () => {
    await open({ roomMap: WORKED });
    await click(screen.getByTestId("dock-room"));
    await click(screen.getByTestId("room-panel-copy"));
    expect(names()).toHaveLength(2);
    expect(screen.getByTestId("room-picker")).toHaveTextContent("roomMap:rooms.defaultName 2");
    await keys(document.querySelector(".lm-room-editor")!, "z", { ctrlKey: true });
    await flush();
    expect(names()).toEqual(["room-1"]);
    expect(onDisk().roomMap).toEqual(WORKED);
  });
});
