/**
 * windowShellState — the write queue behind `saveShellState`. Doubles and mock
 * strategy: `./support/windowTestHarness`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SHELL_STATE_SCHEMA_VERSION, type ShellState } from "@/shared/contracts/shell";
import { migrateShellState } from "../migrations";
import { loadShellState, saveShellState } from "../windowShellState";
import { makeLegacyHueZone } from "./support/migrationFixtures";
import { wholeFile, type StoredState } from "./support/wholeFiles";
import { backend, makePersistedState, setupPersistedState } from "@/features/shell/__tests__/support/windowTestHarness";

const harness = await vi.hoisted(() => import("@/features/shell/__tests__/support/windowTestHarness"));

vi.mock("@tauri-apps/api/core", () => harness.tauriCoreModule);
vi.mock("@tauri-apps/api/window", () => harness.tauriWindowModule);
vi.mock("@tauri-apps/api/event", () => harness.tauriEventModule);

beforeEach(() => {
  harness.resetWindowHarness();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Scenario 9 — concurrent writers
// ---------------------------------------------------------------------------

// An older build opens this file, leaves its version alone and puts its own default back on every
// save, so nothing it wrote is behind the version that says so.
describe("a current file an older build saved into", () => {
  const AREA = "1a2b3c4d-area-living";
  const visited = () => {
    const state = wholeFile("v1.5.4/hue");
    return {
      ...migrateShellState(state),
      startupEnabled: false,
      roomMapVersion: 15,
      credentialStorageBackend: "keychain",
      hueChannelRegionOverrides: { [AREA]: { 1: "right" } },
    } as unknown as StoredState;
  };

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
  });

  it("takes over the zones, lights and region choices it wrote", async () => {
    const state = visited();
    state.roomMap!.hueZones = [makeLegacyHueZone({ id: "zone-old", name: "Desk", entertainmentAreaId: AREA })];
    state.roomMap!.hueChannels.push({ channelIndex: 7, x: 0.1, y: 0.1, z: 0 });
    backend.seed(state);

    const loaded = (await loadShellState()) as StoredState;

    expect(loaded).toEqual(backend.state());
    expect(loaded.schemaVersion).toBe(SHELL_STATE_SCHEMA_VERSION);
    expect(loaded.roomMap!.zones.map((zone) => zone.name)).toEqual(["Hue zone 1", "Hue zone 2", "Desk"]);
    expect(loaded.roomMap!.hueChannels.find((channel) => channel.channelIndex === 7)).toMatchObject({ channelIndex: 7, entertainmentAreaId: AREA });
    expect(loaded.roomMap!.hueChannels.find((channel) => channel.channelIndex === 1)).toMatchObject({ x: 1, y: 0 });
    for (const retired of ["startupEnabled", "roomMapVersion", "hueChannelRegionOverrides"]) expect(loaded).not.toHaveProperty(retired);
  });

  it("leaves what this version wrote as it was", async () => {
    const state = visited();
    const { startupEnabled: _s, roomMapVersion: _r, hueChannelRegionOverrides: _h, ...ours } = state;
    delete ours.hueAppKey;
    delete ours.hueClientKey;
    backend.seed({ ...ours, startupEnabled: false });

    expect(await loadShellState()).toEqual(ours);
  });

  // It paired again, so the keychain's pair may be another bridge's. Without the marker the normal
  // move to the keychain runs on the new one.
  it("lets a key it stored in the clear move to the keychain", async () => {
    backend.seed(visited());
    const loaded = await loadShellState();
    expect(loaded.hueAppKey).toBe("APPKEY-PLAINTEXT");
    expect(loaded).not.toHaveProperty("credentialStorageBackend");
  });

  it("keeps the keychain's pairing when it stored no key", async () => {
    const state = visited();
    delete state.hueAppKey;
    delete state.hueClientKey;
    backend.seed(state);
    expect((await loadShellState()).credentialStorageBackend).toBe("keychain");
  });

  it("is left alone when a newer version than this one wrote it", async () => {
    const newer = { ...visited(), schemaVersion: SHELL_STATE_SCHEMA_VERSION + 1 } as unknown as StoredState;
    backend.seed(newer);
    await loadShellState();
    expect(backend.replaces()).toHaveLength(0);
  });
});

describe("Scenario 9 — concurrent saveShellState calls do not revert each other", () => {
  /** Answer on a later macrotask, not a microtask — otherwise the first writer
   * always finishes before the second one is sent and nothing interleaves. */
  function usePersistentStore(initial: ShellState) {
    setupPersistedState(initial);
    backend.useMacrotaskLatency(true);
    return () => backend.state() as unknown as ShellState;
  }

  it("keeps both fields when two writers start from the same snapshot", async () => {
    const read = usePersistentStore(makePersistedState({}));

    await Promise.all([
      saveShellState({ lastSection: "devices" }),
      saveShellState({ hasCompletedOnboarding: true }),
    ]);

    expect(read().lastSection).toBe("devices");
    expect(read().hasCompletedOnboarding).toBe(true);
  });

  it("a rejected write does not wedge the writes queued behind it", async () => {
    const read = usePersistentStore(makePersistedState({}));
    backend.failNextWrite(new Error("disk full"));

    await expect(saveShellState({ lastSection: "devices" })).rejects.toThrow("disk full");
    await saveShellState({ hasCompletedOnboarding: true });

    expect(read().hasCompletedOnboarding).toBe(true);
  });

  it("sends an undefined value as a removal, so the key leaves the file", async () => {
    const read = usePersistentStore(
      makePersistedState({ hueAppKey: "plain-user", hueClientKey: "plain-key" }),
    );

    await saveShellState({
      hueAppKey: undefined,
      hueClientKey: undefined,
      credentialStorageBackend: "keychain",
    });

    expect(read()).not.toHaveProperty("hueAppKey");
    expect(read()).not.toHaveProperty("hueClientKey");
    expect(read().credentialStorageBackend).toBe("keychain");
    const patches = backend.patches();
    expect(patches[patches.length - 1].remove).toEqual(["hueAppKey", "hueClientKey"]);
  });
});

// ---------------------------------------------------------------------------
// Scenario 10 — the write queue survives a failure and holds its order
// ---------------------------------------------------------------------------

