import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SavedDisplay } from "@/shared/contracts/display";
import { DEFAULT_SHELL_STATE, SHELL_STATE_SCHEMA_VERSION } from "@/shared/contracts/shell";
import fixture from "@/shared/contracts/__tests__/fixtures/savedDisplay.json";
import { createFakeShellStateBackend } from "@/test/fakeShellStateBackend";

let backend = createFakeShellStateBackend();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) =>
    backend.invoke(command, args) ?? Promise.reject(new Error(`unexpected invoke: ${command}`)),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));

import { shellStore } from "@/features/persistence/shellStore";

// What Rust reads of a record has to be the contract's type, field for field.
const records: Array<SavedDisplay | null> = fixture.cases.map(({ reads }) => reads);

describe("the chosen display's record", () => {
  beforeEach(() => {
    backend = createFakeShellStateBackend();
  });

  it.each(fixture.cases)("is carried through a load and another key's save: $name", async ({ state }) => {
    const stored: Record<string, unknown> = { schemaVersion: SHELL_STATE_SCHEMA_VERSION, ...state };
    backend.seed(stored);

    await shellStore.load();
    await shellStore.save({ uiZoom: 110 });

    expect(backend.state()).toEqual({ ...stored, uiZoom: 110 });
  });

  it("has no default, so an absent one is never written", () => {
    expect(DEFAULT_SHELL_STATE).not.toHaveProperty("captureDisplay");
    expect(records).toHaveLength(fixture.cases.length);
  });
});
