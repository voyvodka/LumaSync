// The latch behind the shell's "settings can't be saved" notice, driven the
// way the dev mock's `persist-failing` scenario drives it: Rust refusing every
// write with SHELL_STATE_WRITE_FAILED.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SHELL_COMMANDS, SHELL_STATE_SCHEMA_VERSION } from "@/shared/contracts/shell";
import { createFakeShellStateBackend } from "@/test/fakeShellStateBackend";

import {
  __resetShellStateWriteHealthForTests,
  isShellStateWriteFailing,
  reportShellStateWrite,
} from "../writeHealth";
import { shellStore } from "../shellStore";
import { onShellStateSaved } from "../windowShellState";

let backend = createFakeShellStateBackend();
let writesFail = false;

const WRITE_COMMANDS: readonly string[] = [SHELL_COMMANDS.PATCH_SHELL_STATE, SHELL_COMMANDS.REPLACE_SHELL_STATE];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => {
    if (writesFail && WRITE_COMMANDS.includes(command)) {
      return Promise.reject(new Error("SHELL_STATE_WRITE_FAILED: shell-state write refused"));
    }
    return backend.invoke(command, args) ?? Promise.reject(new Error(`unexpected invoke: ${command}`));
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (event: { event: string; payload: unknown }) => void) =>
    backend.listen(event, handler),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: vi.fn<() => unknown>() }));

describe("shell-state write health", () => {
  beforeEach(() => {
    backend = createFakeShellStateBackend({ schemaVersion: SHELL_STATE_SCHEMA_VERSION });
    writesFail = false;
    __resetShellStateWriteHealthForTests();
  });
  afterEach(() => {
    __resetShellStateWriteHealthForTests();
  });

  it("latches when a save is refused, and the caller still sees the rejection", async () => {
    writesFail = true;

    await expect(shellStore.save({ language: "tr" })).rejects.toThrow("SHELL_STATE_WRITE_FAILED");
    expect(isShellStateWriteFailing()).toBe(true);
  });

  it("clears on the next write that lands", async () => {
    writesFail = true;
    await expect(shellStore.save({ showNerdStats: true })).rejects.toThrow();
    expect(isShellStateWriteFailing()).toBe(true);

    writesFail = false;
    await shellStore.save({ showNerdStats: true });
    expect(isShellStateWriteFailing()).toBe(false);
  });

  it("clears on a write of Rust's that lands", async () => {
    const stop = onShellStateSaved(() => {});
    reportShellStateWrite(false);

    await backend.invoke(SHELL_COMMANDS.PATCH_SHELL_STATE, {
      patch: { set: { selectedDisplayId: "display-2" }, remove: [], writerId: "rust" },
    });

    await vi.waitFor(() => expect(isShellStateWriteFailing()).toBe(false));
    stop();
  });

  it("latches on a refused read-modify-write too", async () => {
    writesFail = true;

    await expect(shellStore.update(() => ({ roomMapShowGrid: true }))).rejects.toThrow();
    expect(isShellStateWriteFailing()).toBe(true);
  });

  it("stays clear while writes land", async () => {
    await shellStore.save({ lastSection: "system" });
    await shellStore.update(() => ({ roomMapShowGrid: false }));
    expect(isShellStateWriteFailing()).toBe(false);
  });
});

// Rust refuses the whole message for one half of a character, and a writer that keeps its text would be refused for
// good.
describe("a text with half a character in it", () => {
  const HALF = "\ud83d";
  const scene = (name: string) => ({ id: "a", kind: "off", name }) as never;

  beforeEach(() => {
    backend = createFakeShellStateBackend({ schemaVersion: SHELL_STATE_SCHEMA_VERSION });
    writesFail = false;
    __resetShellStateWriteHealthForTests();
  });

  it("is refused by the file as Rust would", async () => {
    await expect(backend.invoke(SHELL_COMMANDS.PATCH_SHELL_STATE, { patch: { set: { language: HALF }, remove: [] } })).rejects.toThrow("surrogate");
  });

  it("is saved without it, and whoever listens hears what was saved", async () => {
    const heard: unknown[] = [];
    const stop = onShellStateSaved((saved) => heard.push(saved.scenes));
    await shellStore.save({ scenes: [scene(`Film ${HALF}`)] });
    expect(backend.state()?.scenes).toEqual([{ id: "a", kind: "off", name: "Film " }]);
    const after = await shellStore.update((now) => ({ scenes: [...(now.scenes ?? []), scene(`😀${HALF}`)] }));
    stop();
    expect(after.scenes).toHaveLength(2);
    expect(backend.state()?.scenes).toEqual(after.scenes);
    expect(heard).toEqual([[scene("Film ")], after.scenes]);
    expect(isShellStateWriteFailing()).toBe(false);
  });
});
