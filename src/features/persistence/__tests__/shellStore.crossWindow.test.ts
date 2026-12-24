// Two windows, one Rust-owned file. Each "window" is its own module graph —
// its own write queue, writer id and listeners — reaching one stand-in for
// `commands/shell_state.rs` through the real invoke bridge.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";
import { SHELL_COMMANDS, SHELL_STATE_SCHEMA_VERSION, type ShellState } from "@/shared/contracts/shell";
import { createFakeShellStateBackend } from "@/test/fakeShellStateBackend";

type Invoke = (command: string, args?: unknown) => Promise<unknown>;

let backend = createFakeShellStateBackend();
let invokeThrough: Invoke = (command, args) =>
  backend.invoke(command, args) ?? Promise.reject(new Error(`unexpected invoke: ${command}`));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => invokeThrough(command, args),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (event: { event: string; payload: unknown }) => void) =>
    backend.listen(event, handler),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: vi.fn() }));

async function openWindow() {
  vi.resetModules();
  return import("@/features/persistence/shellStore");
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  backend = createFakeShellStateBackend({ schemaVersion: SHELL_STATE_SCHEMA_VERSION });
  invokeThrough = (command, args) =>
    backend.invoke(command, args) ?? Promise.reject(new Error(`unexpected invoke: ${command}`));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("two windows writing the same shell state", () => {
  it("keeps both windows' keys when they patch at the same time", async () => {
    backend.useMacrotaskLatency(true);
    const main = await openWindow();
    const popup = await openWindow();
    expect(main.saveShellState).not.toBe(popup.saveShellState);

    await Promise.all([
      main.shellStore.save({ lastSection: "devices" }),
      popup.shellStore.save({ ledPreviewPopupCenterX: 640, ledPreviewPopupCenterY: 400 }),
      main.shellStore.save({ uiMode: "full" }),
      popup.shellStore.save({ trayHintShown: true }),
    ]);

    expect(await main.shellStore.load()).toMatchObject({
      lastSection: "devices",
      uiMode: "full",
      ledPreviewPopupCenterX: 640,
      ledPreviewPopupCenterY: 400,
      trayHintShown: true,
    });
    expect(await popup.shellStore.load()).toEqual(await main.shellStore.load());
  });

  it("tells one window's listeners about the other window's save, once", async () => {
    const main = await openWindow();
    const popup = await openWindow();
    const heardInMain: unknown[] = [];
    const heardInPopup: unknown[] = [];
    main.shellStore.onSaved((saved) => heardInMain.push(saved));
    popup.shellStore.onSaved((saved) => heardInPopup.push(saved));

    await popup.shellStore.save({ trayHintShown: false, lastHueAreaId: undefined });
    await flush();

    expect(heardInMain).toEqual([{ trayHintShown: false, lastHueAreaId: undefined }]);
    expect(heardInPopup).toEqual([{ trayHintShown: false, lastHueAreaId: undefined }]);
  });
});

// A read's answer can be older than a write by the time it is handed over.
describe("a load asked for after a write has landed", () => {
  /** Holds the answer of the next read until released, as a busy launch does. */
  function holdNextRead() {
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    let answered = () => {};
    const read = new Promise<void>((resolve) => (answered = resolve));
    let held = false;
    invokeThrough = async (command, args) => {
      const answer = await backend.invoke(command, args);
      if (command === SHELL_COMMANDS.GET_SHELL_STATE && !held) {
        held = true;
        answered();
        await released;
      }
      return answer;
    };
    return { release, read };
  }

  it("does not join a read begun before another window's write", async () => {
    const main = await openWindow();
    const popup = await openWindow();
    let heard = () => {};
    const told = new Promise<void>((resolve) => (heard = resolve));
    let after: Promise<ShellState> | undefined;
    main.shellStore.onSaved(() => {
      after = main.shellStore.load();
      heard();
    });
    const { release, read } = holdNextRead();

    const before = main.shellStore.load();
    await read;
    await popup.shellStore.save({ lastSection: "devices" });
    await told;
    release();
    await before;

    expect((await after)?.lastSection).toBe("devices");
  });

  it.each([
    ["save", (store: Awaited<ReturnType<typeof openWindow>>["shellStore"]) => store.save({ lastSection: "devices" })],
    ["update", (store: Awaited<ReturnType<typeof openWindow>>["shellStore"]) => store.update(() => ({ lastSection: "devices" }))],
  ])("does not join a read begun while this window's %s was on its way", async (_name, write) => {
    const main = await openWindow();
    const { shellStore } = main;
    let land = () => {};
    const mayLand = new Promise<void>((resolve) => (land = resolve));
    let snapshotTaken = () => {};
    const taken = new Promise<void>((resolve) => (snapshotTaken = resolve));
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    let loading = false;
    invokeThrough = async (command, args) => {
      if (command !== SHELL_COMMANDS.GET_SHELL_STATE) await mayLand;
      const answer = await backend.invoke(command, args);
      if (loading && command === SHELL_COMMANDS.GET_SHELL_STATE) {
        loading = false;
        snapshotTaken();
        await released;
      }
      return answer;
    };

    const writing = write(shellStore);
    await flush();
    loading = true;
    const during = shellStore.load();
    await taken;
    land();
    await writing;
    const after = shellStore.load();
    release();
    await during;

    expect((await after).lastSection).toBe("devices");
  });
});

describe("the migration write-back", () => {
  const LEGACY = { schemaVersion: 5, lastSection: "lights", hueChannelRegionOverrides: {} };

  it("replaces the stored object when nothing else wrote in between", async () => {
    backend.seed(LEGACY);
    const main = await openWindow();

    const loaded = await main.shellStore.load();

    expect(loaded.schemaVersion).toBe(SHELL_STATE_SCHEMA_VERSION);
    expect(backend.state()).toMatchObject({ schemaVersion: SHELL_STATE_SCHEMA_VERSION });
    expect(backend.state()).not.toHaveProperty("hueChannelRegionOverrides");
    expect(backend.replaces()).toHaveLength(1);
  });

  it("re-migrates instead of overwriting a patch that landed after its read", async () => {
    backend.seed(LEGACY);
    const popup = await openWindow();
    const main = await openWindow();
    let raced = false;
    invokeThrough = async (command, args) => {
      const answer = await backend.invoke(command, args);
      if (command === SHELL_COMMANDS.GET_SHELL_STATE && !raced) {
        raced = true;
        // The popup's save lands between the main window's read and write-back.
        await popup.shellStore.save({ trayHintShown: true });
      }
      return answer;
    };

    const loaded = await main.shellStore.load();

    expect(loaded.trayHintShown).toBe(true);
    expect(backend.state()).toMatchObject({
      schemaVersion: SHELL_STATE_SCHEMA_VERSION,
      trayHintShown: true,
    });
    expect(backend.state()).not.toHaveProperty("hueChannelRegionOverrides");
  });

  it("returns the migrated state when the write-back is refused outright", async () => {
    backend.seed(LEGACY);
    const twin = await openWindow();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    invokeThrough = (command, args) =>
      command === SHELL_COMMANDS.REPLACE_SHELL_STATE
        ? Promise.reject("replace_shell_state not allowed on window led-twin-overlay-0")
        : backend.invoke(command, args)!;

    const loaded = await twin.shellStore.load();

    expect(loaded.schemaVersion).toBe(SHELL_STATE_SCHEMA_VERSION);
    expect(loaded).not.toHaveProperty("hueChannelRegionOverrides");
    expect(backend.state()).toMatchObject({ schemaVersion: 5 });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("[LumaSync] migration: write-back failed"),
      expect.anything(),
    );
  });

  it("writes back a legacy state that carries no version at all", async () => {
    backend.seed({ lastSection: "system" });
    const main = await openWindow();

    await main.shellStore.load();

    expect(backend.state()).toMatchObject({
      lastSection: "system",
      schemaVersion: SHELL_STATE_SCHEMA_VERSION,
    });
  });

  it("leaves a current state alone", async () => {
    const main = await openWindow();

    await main.shellStore.load();

    expect(backend.replaces()).toHaveLength(0);
    expect(backend.revision()).toBe(0);
  });
});

// A nested key saved with load-then-save reverts whatever another writer put
// in it between the read and the save: a connect adding a USB strip took the
// Hue channels a bridge sync had just written into `roomMap` with it.
describe("update, the revision-guarded read-modify-write", () => {
  const CHANNEL_A = { channelIndex: 0, x: 1, y: 1, z: 0 };
  const CHANNEL_B = { channelIndex: 1, x: 2, y: 1, z: 0 };
  const STRIP = { stripId: "usb-a", startX: 1, startY: 1, endX: 4, endY: 1, ledCount: 60, portName: "COM3" };

  function seedRoomMap() {
    backend.seed({
      schemaVersion: SHELL_STATE_SCHEMA_VERSION,
      roomMap: { ...DEFAULT_ROOM_MAP, hueChannels: [CHANNEL_A] },
    });
  }

  it("re-reads and re-applies when another write lands between its read and its write", async () => {
    seedRoomMap();
    const main = await openWindow();
    const other = await openWindow();
    let raced = false;
    invokeThrough = async (command, args) => {
      const answer = await backend.invoke(command, args);
      if (command === SHELL_COMMANDS.GET_SHELL_STATE && !raced) {
        raced = true;
        // A bridge sync writes a channel between this read and the write.
        const current = await other.shellStore.load();
        await other.shellStore.save({
          roomMap: { ...current.roomMap, hueChannels: [CHANNEL_A, CHANNEL_B] } as ShellState["roomMap"],
        });
      }
      return answer;
    };
    const heard: unknown[] = [];
    main.shellStore.onSaved((saved) => heard.push(saved));
    let calls = 0;

    await main.shellStore.update((current) => {
      calls += 1;
      const roomMap = current.roomMap ?? DEFAULT_ROOM_MAP;
      return { roomMap: { ...roomMap, usbStrips: [...roomMap.usbStrips, STRIP] }, lastSection: "devices" };
    });

    expect(calls).toBe(2);
    const stored = backend.state() as Partial<ShellState>;
    expect(stored.roomMap?.hueChannels).toEqual([CHANNEL_A, CHANNEL_B]);
    expect(stored.roomMap?.usbStrips).toEqual([STRIP]);
    // Its own write reaches its listeners once; the echo is dropped.
    await flush();
    expect(heard.filter((saved) => (saved as Partial<ShellState>).lastSection === "devices")).toHaveLength(1);
  });

  it("writes nothing when the update has nothing to change", async () => {
    seedRoomMap();
    const main = await openWindow();
    const before = backend.revision();

    await main.shellStore.update(() => null);

    expect(backend.revision()).toBe(before);
  });
});
