import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StoredAppRule } from "@/shared/contracts/appLight";
import type { ShellState } from "@/shared/contracts/shell";

const listeners: ((saved: Partial<ShellState>) => void)[] = [];
const disk: { state: Partial<ShellState>; writes: Partial<ShellState>[]; gate: Promise<void> | null; fails: boolean } = {
  state: {},
  writes: [],
  gate: null,
  fails: false,
};

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    update: async (fn: (state: Partial<ShellState>) => Partial<ShellState> | null) => {
      await disk.gate;
      if (disk.fails) throw new Error("SHELL_STATE_WRITE_FAILED");
      const partial = fn(structuredClone(disk.state));
      if (partial) {
        disk.writes.push(partial);
        disk.state = { ...disk.state, ...partial };
        for (const listener of listeners) listener(partial);
      }
      return disk.state;
    },
    onSaved: (listener: (saved: Partial<ShellState>) => void) => {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    },
  },
}));

import { withRule, withoutRule } from "../../model/appRules";
import { __resetAppRulesForTests, editAppRules, hydrateAppRules, useAppRules } from "../appRulesStore";

const game: StoredAppRule = { id: "game", match: { appId: "Vendor.Game" }, name: "Game", kind: "ambilight" };
const player: StoredAppRule = { id: "player", match: { appId: "Vendor.Player" }, name: "Player", sceneId: "seed-movie" };
const add = (rule: StoredAppRule) => editAppRules((now) => ({ ...now, listed: withRule(now.listed, rule) }));

function opened(state: Partial<ShellState> = {}) {
  disk.state = state;
  hydrateAppRules(state);
  return renderHook(() => useAppRules()).result;
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  __resetAppRulesForTests();
  Object.assign(disk, { state: {}, writes: [], gate: null, fails: false });
  vi.restoreAllMocks();
});

describe("the rules of the apps", () => {
  it("open on what is stored and follow every save", () => {
    const rules = opened({ appRules: [game], fullScreenRule: { kind: "off" } });
    expect(rules.current).toEqual({ listed: [game], fullScreen: { kind: "off" } });
    act(() => listeners.forEach((tell) => tell({ appRules: [player] })));
    expect(rules.current).toEqual({ listed: [player], fullScreen: { kind: "off" } });
    act(() => listeners.forEach((tell) => tell({ fullScreenRule: undefined })));
    expect(rules.current.fullScreen).toBeNull();
  });

  it("show an edit before it is written", async () => {
    const rules = opened();
    let write = () => {};
    disk.gate = new Promise((resolve) => {
      write = resolve;
    });
    let adding: Promise<void> | undefined;
    act(() => {
      adding = add(game);
    });
    expect(rules.current.listed).toEqual([game]);
    write();
    await act(async () => adding);
    expect(disk.state.appRules).toEqual([game]);
  });

  // Rust knows a scene by the saved list: without this the first app of a new user would do nothing.
  it("save the scenes with the first entry that names one, and only then", async () => {
    opened();
    await act(() => add(game));
    expect(disk.writes).toEqual([{ appRules: [game] }]);
    await act(() => add(player));
    expect(disk.writes[1]?.scenes?.map(({ id }) => id)).toContain("seed-movie");
    await act(() => editAppRules((now) => ({ ...now, fullScreen: { sceneId: "seed-movie" } })));
    expect(disk.writes[2]).toEqual({ fullScreenRule: { sceneId: "seed-movie" } });
  });

  it("take the light of other full-screen apps out of the file again", async () => {
    opened({ fullScreenRule: { kind: "off" } });
    await act(() => editAppRules((now) => ({ ...now, fullScreen: null })));
    expect(disk.writes).toEqual([{ fullScreenRule: undefined }]);
  });

  it("go back to what is stored when a write fails, and say so", async () => {
    const rules = opened({ appRules: [game] });
    disk.fails = true;
    await act(async () => {
      await expect(editAppRules((now) => ({ ...now, listed: withoutRule(now.listed, "game") }))).rejects.toThrow();
    });
    expect(rules.current.listed).toEqual([game]);
  });

  it("leave a list in another shape as it is", async () => {
    const rules = opened({ appRules: { 1: {} } as unknown as StoredAppRule[] });
    expect(rules.current.listed).toEqual([]);
    await act(async () => {
      await expect(add(game)).rejects.toThrow("APP_RULES_UNREADABLE");
    });
    expect(disk.writes).toEqual([]);
  });
});
