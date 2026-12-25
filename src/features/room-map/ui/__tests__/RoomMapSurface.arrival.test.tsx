/** The editor and the templates are chunks of their own: what is on screen until each is in. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { lightsNow } from "@/test/lights";

import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: async () => () => {} }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn<() => Promise<null>>().mockResolvedValue(null) }));

const store = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    onSaved: () => () => {},
    load: () => Promise.resolve(store.state),
    update: async () => store.state,
  },
}));

const viewer = vi.hoisted(() => ({ fail: null as ((error: unknown) => void) | null }));
vi.mock("@/features/room-view/ui/RoomView3DHost", () => ({
  RoomView3DHost: ({ onFail }: { onFail: (error: unknown) => void }) => {
    viewer.fail = onFail;
    return <div data-testid="room-view-3d" />;
  },
}));

interface Chunk {
  asked: boolean;
  arrive: () => Promise<void>;
}

/** A chunk that cannot be read until the test mends it. */
function brokenChunk(path: string, module: object) {
  const made = { reads: 0, mended: false };
  vi.doMock(path, () => {
    made.reads += 1;
    if (!made.mended) throw new Error("chunk missing");
    return module;
  });
  return made;
}

/** Stands a module in for a chunk that comes when the test says so. */
function chunk(path: string, module: object): Chunk {
  let open = () => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  const made: Chunk = {
    asked: false,
    arrive: () =>
      act(async () => {
        open();
        await vi.dynamicImportSettled();
      }),
  };
  vi.doMock(path, async () => {
    made.asked = true;
    await gate;
    return module;
  });
  return made;
}

let editor: Chunk;
let templates: Chunk;

beforeEach(() => {
  // Each test reads the chunks for the first time.
  vi.resetModules();
  editor = chunk("../RoomMapEditor", { RoomMapEditor: ({ focusOnMount }: { focusOnMount?: boolean }) => <div data-testid="editor" data-focus={focusOnMount} /> });
  templates = chunk("../TemplateSelector", {
    TemplateSelector: ({ onSelect }: { onSelect: (config: RoomMapConfig) => void }) => <button type="button" data-testid="templates" onClick={() => onSelect(DEFAULT_ROOM_MAP)} />,
  });
});

async function open(roomMap: Partial<RoomMapConfig>) {
  store.state = { roomMap: { ...DEFAULT_ROOM_MAP, ...roomMap } };
  const { lightsStore } = await import("@/features/lights/state/lightsStore");
  lightsStore.ingest(lightsNow());
  const { RoomMapSurface } = await import("../RoomMapSurface");
  render(<RoomMapSurface />);
  await act(async () => {});
}

const DRAWN = { tvAnchor: { x: 2, y: 0.2, width: 1.2, height: 0.1 } };
const radio = (name: string) => screen.getByRole("radio", { name });

describe("RoomMapSurface — a face still being read", () => {
  it("is not asked for by a room that is only looked at", async () => {
    await open(DRAWN);
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
    expect([editor.asked, templates.asked]).toEqual([false, false]);
  });

  it("is asked for as the switch is pointed at or focused, before the press", async () => {
    await open(DRAWN);
    fireEvent.pointerEnter(radio("roomMap:face.edit").closest('[role="radiogroup"]')!.parentElement!);
    await vi.waitFor(() => expect(editor.asked).toBe(true));
  });

  it("leaves the room up after a press on Edit, and opens on the one press", async () => {
    await open(DRAWN);
    const edit = radio("roomMap:face.edit");
    act(() => {
      edit.focus();
      edit.click();
    });
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
    expect(screen.queryByText("roomMap:loading")).toBeNull();

    await editor.arrive();
    expect(screen.getByTestId("editor")).toBeInTheDocument();
    expect(screen.queryByTestId("room-view-3d")).toBeNull();
    expect(edit).toHaveFocus();
    expect(edit).toHaveAttribute("aria-checked", "true");
  });

  it("stays away when View was pressed after Edit", async () => {
    await open(DRAWN);
    act(() => radio("roomMap:face.edit").click());
    act(() => radio("roomMap:face.view").click());
    await editor.arrive();
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
    expect(screen.queryByTestId("editor")).toBeNull();
  });

  it("is waited for under the map's own line when the room could not be drawn", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await open(DRAWN);
    act(() => viewer.fail?.(new Error("no WebGL")));
    expect(screen.getByText("roomMap:loading")).toBeVisible();
    await editor.arrive();
    expect(screen.getByTestId("editor")).toBeInTheDocument();
    expect(screen.queryByText("roomMap:loading")).toBeNull();
  });

  it("says in the editor's place that it could not be read, and reads it again on a press", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = brokenChunk("../RoomMapEditor", { RoomMapEditor: () => <div data-testid="editor" /> });
    await open(DRAWN);
    // Pointed at first: a failed preload must not be the last word.
    fireEvent.pointerEnter(radio("roomMap:face.edit").closest('[role="radiogroup"]')!.parentElement!);
    await act(() => vi.dynamicImportSettled());
    await act(async () => radio("roomMap:face.edit").click());
    await act(() => vi.dynamicImportSettled());
    expect(screen.getByText("roomMap:partUnloaded")).toBeInTheDocument();

    await act(async () => radio("roomMap:face.view").click());
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();

    await act(async () => radio("roomMap:face.edit").click());
    await act(() => vi.dynamicImportSettled());
    expect(screen.getByText("roomMap:partUnloaded")).toBeInTheDocument();
    broken.mended = true;
    const before = broken.reads;
    await act(async () => screen.getByRole("button", { name: "roomMap:persistRetry" }).click());
    await act(() => vi.dynamicImportSettled());
    expect(screen.getByTestId("editor")).toBeInTheDocument();
    expect(broken.reads).toBeGreaterThan(before);
    expect(before).toBeLessThan(6);
  });

  it("keeps the map's own line up until an empty map's templates are in, and reads the editor behind them", async () => {
    await open({});
    expect(screen.getByText("roomMap:loading")).toBeVisible();
    expect(editor.asked).toBe(false);
    await templates.arrive();
    expect(screen.getByTestId("templates")).toBeInTheDocument();
    expect(screen.queryByText("roomMap:loading")).toBeNull();
    await vi.waitFor(() => expect(editor.asked).toBe(true));
  });
});
