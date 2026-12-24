import { describe, expect, it } from "vitest";

import { normalizeLedCalibrationConfig } from "@/features/calibration/model/contracts";
import { readStoredStrips } from "@/features/strips/model/storedStrips";
import { SHELL_STATE_SCHEMA_VERSION, SHELL_STORE_KEY } from "@/shared/contracts/shell";

import { argumentsFor, LOADS, movesLights, settingsFor } from "../lib/loads.mjs";

describe("the settings a measured app starts with", () => {
  it.each(Object.entries(LOADS))("%s names its light, its window and one strip that is this computer", (_name, load) => {
    const file = settingsFor(load, "192.0.2.7");
    expect(Object.keys(file)).toEqual([SHELL_STORE_KEY]);
    const state = file[SHELL_STORE_KEY];
    // Of an older schema it would be migrated, and written, on the first start.
    expect(state.schemaVersion).toBe(SHELL_STATE_SCHEMA_VERSION);
    expect(state.lightingMode.kind).toBe(load.mode);
    const strips = readStoredStrips(state.ledStrips);
    expect(strips.map(({ transport }) => transport)).toEqual([
      { kind: "wled", sink: { ip: "192.0.2.7", port: 4048, ledCount: 164, protocol: "ddp" } },
    ]);
    expect(normalizeLedCalibrationConfig(strips[0].layout)).toMatchObject(strips[0].layout);
  });

  it("names no Hue bridge", () => {
    expect(JSON.stringify(settingsFor(LOADS.effect, "192.0.2.7"))).not.toMatch(/hue/i);
  });

  it("goes on running after its window is closed only where that is measured", () => {
    expect(settingsFor(LOADS["off-closed"], "192.0.2.7")[SHELL_STORE_KEY].closeAction).toBe("tray");
    expect(settingsFor(LOADS["off-full"], "192.0.2.7")[SHELL_STORE_KEY].closeAction).toBe("quit");
  });

  it("waits for changing lights only where the screen moves under them", () => {
    const moving = Object.keys(LOADS).filter((name) => movesLights(LOADS[name]));
    expect(moving).toEqual(["ambilight-page", "ambilight-film", "preview-open", "preview-closed"]);
  });

  it("starts in the tray only where no window is asked for", () => {
    expect(argumentsFor(LOADS["off-tray"])).toEqual(["--tray"]);
    expect(argumentsFor(LOADS["off-full"])).toEqual([]);
  });
});
