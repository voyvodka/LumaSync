import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { normalizeLedCalibrationConfig } from "@/features/calibration/model/contracts";
import { isRoomMapEmpty } from "@/features/room-map/model/roomTemplate";
import { readStoredStrips } from "@/features/strips/model/storedStrips";
import { SECTION_IDS, SHELL_STATE_SCHEMA_VERSION, SHELL_STORE_KEY } from "@/shared/contracts/shell";

import { argumentsFor, LOADS, movesLights, refusalFor, settingsFor } from "../lib/loads.mjs";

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

  it("has a room to draw where the 3D room is measured, and looks for it there", () => {
    const load = LOADS["room-3d"];
    expect(isRoomMapEmpty(settingsFor(load, "192.0.2.7")[SHELL_STORE_KEY].roomMap)).toBe(false);
    expect(settingsFor(LOADS["off-full"], "192.0.2.7")[SHELL_STORE_KEY].roomMap).toBeUndefined();
    // A window opens on Lights whatever was open last, so the tab is pressed.
    expect(load.press).toBe(`[data-testid="section-tab-${SECTION_IDS.ROOM_MAP}"]`);
    expect(load.shows).toBe('[data-testid="room-view-3d"] canvas');
    expect(readFileSync("src/features/room-view/ui/RoomView3DHost.tsx", "utf8")).toContain('data-testid="room-view-3d"');
  });

  it("waits for changing lights only where the screen moves under them", () => {
    const moving = Object.keys(LOADS).filter((name) => movesLights(LOADS[name]));
    expect(moving).toEqual(["ambilight-page", "ambilight-film", "preview-open", "preview-closed"]);
  });

  it("is refused with administrator rights where its page has to be reached, and only there", () => {
    const all = Object.keys(LOADS);
    const reached = ["room-3d", "off-closed", "preview-open", "preview-closed"];
    expect(refusalFor(all, false)).toBeNull();
    expect(refusalFor(all.filter((name) => !reached.includes(name)), true)).toBeNull();
    expect(refusalFor(["effect", "room-3d", "solid"], true)).toBe(
      "refused: with administrator rights the page of room-3d cannot be reached; use an ordinary terminal, or leave them out with --only effect --only solid",
    );
    expect(refusalFor(reached, true)).toBe(
      `refused: with administrator rights the page of ${reached.join(", ")} cannot be reached; use an ordinary terminal`,
    );
  });

  it("starts in the tray only where no window is asked for", () => {
    expect(argumentsFor(LOADS["off-tray"])).toEqual(["--tray"]);
    expect(argumentsFor(LOADS["off-full"])).toEqual([]);
  });
});
