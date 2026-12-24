/** One record a crash or a hand edit broke, in an otherwise good file: the rest still upgrades. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SHELL_STATE_SCHEMA_VERSION } from "@/shared/contracts/shell";

import { migrateShellState } from "../migrations";
import { WHOLE_FILES, wholeFile, type StoredState } from "./support/wholeFiles";

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

type Json = Record<string, unknown> & { [key: string]: any };

function upgradeWith(name: string, damage: (state: Json) => void): Json {
  const state = wholeFile(name);
  damage(state);
  return migrateShellState(state) as unknown as Json;
}

const logged = () => warn.mock.calls.map((call: unknown[]) => String(call[0])).join("\n");

describe("a damaged record", () => {
  const good = () => migrateShellState(wholeFile("v1.5.4/full-room")) as unknown as Json;

  it.each(["hueChannels", "zones", "usbStrips", "furniture", "imageLayers"])(
    "in roomMap.%s goes alone, and the log says so",
    (list) => {
      const after = upgradeWith("v1.5.4/full-room", (state) => state.roomMap[list].push(null, "x"));

      expect(after).toEqual(good());
      expect(logged()).toContain(`roomMap.${list}`);
      expect(error).not.toHaveBeenCalled();
    },
  );

  it("in the retired hueZones goes alone", () => {
    const after = upgradeWith("v1.5.4/hue", (state) => state.roomMap.hueZones.unshift(null));
    expect(after).toEqual(migrateShellState(wholeFile("v1.5.4/hue")));
  });

  it("that should be a list becomes an empty one, and the rest of the room stays", () => {
    const after = upgradeWith("v1.5.4/full-room", (state) => {
      state.roomMap.hueZones = {};
      state.roomMap.furniture = "x";
    });

    expect(after.schemaVersion).toBe(SHELL_STATE_SCHEMA_VERSION);
    expect(after.roomMap.furniture).toEqual([]);
    expect(after.roomMap.usbStrips).toEqual(good().roomMap.usbStrips);
    expect(after.ledStrips).toEqual(good().ledStrips);
  });

  it("gives a zone that lost its light list the lights bound to it", () => {
    const after = upgradeWith("v1.5.4/hue", (state) => {
      delete state.roomMap.zones[0].channelIndices;
    });
    expect(after).toEqual(migrateShellState(wholeFile("v1.5.4/hue")));
  });

  it("that is the room or the mode itself is dropped, and the strip still moves over", () => {
    const after = upgradeWith("v1.5.4/usb", (state) => {
      state.roomMap = "x";
      state.lightingMode = 7;
    });

    expect(after.schemaVersion).toBe(SHELL_STATE_SCHEMA_VERSION);
    expect(after).not.toHaveProperty("roomMap");
    expect(after).not.toHaveProperty("lightingMode");
    expect(after.ledStrips[0].transport).toEqual({ kind: "serial", portName: "COM5" });
  });

  it("says nothing about a good file", () => {
    migrateShellState(wholeFile("v1.5.5-rc.6/hue-room"));
    expect(logged()).not.toContain("damaged");
  });

  it("never writes a record's contents to the log", () => {
    upgradeWith("v1.5.4/hue", (state) => state.roomMap.hueChannels.push("CLIENTKEY-PLAINTEXT"));
    expect(logged()).not.toContain("CLIENTKEY");
  });

  it("passes over a step that still throws, and runs the ones after it", () => {
    const placement = Object.defineProperty({}, "stripId", {
      enumerable: true,
      get() {
        throw new Error("unreadable");
      },
    });
    const after = upgradeWith("v1.5.4/usb", (state) => {
      state.roomMap.usbStrips = [placement];
    });

    expect(after.schemaVersion).toBe(SHELL_STATE_SCHEMA_VERSION);
    expect(after).not.toHaveProperty("ledStrips");
    expect(after.lastSuccessfulPort).toBe("COM5");
    expect(after).not.toHaveProperty("roomMapVersion");
    expect(error).toHaveBeenCalledWith(expect.stringContaining("step 7 → 8 failed"), expect.any(Error));
  });

  // Every value of every file, replaced in turn by each wrong shape JSON can hold.
  it.each(WHOLE_FILES)("anywhere in %s neither stops the upgrade nor costs a step", (_name, state) => {
    const failures: string[] = [];
    for (const path of pathsOf(state)) {
      if (path[0] === "schemaVersion") continue;
      for (const junk of [null, 7, "x", [], {}, [null]]) {
        const broken = structuredClone(state);
        const parent = path.slice(0, -1).reduce<Json>((at, key) => at[key], broken as unknown as Json);
        parent[path[path.length - 1]!] = structuredClone(junk);
        error.mockClear();
        const after = migrateShellState(broken) as StoredState;
        if (after.schemaVersion !== SHELL_STATE_SCHEMA_VERSION || error.mock.calls.length > 0) {
          failures.push(`${path.join(".")} = ${JSON.stringify(junk)}: ${error.mock.calls.join(" ")}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });
});

function pathsOf(value: unknown, at: string[] = []): string[][] {
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) => [[...at, key], ...pathsOf(child, [...at, key])]);
}
