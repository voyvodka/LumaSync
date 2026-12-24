// What the whole app is measured doing, and the settings that make it start that way.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { STATE_FILE } from "./identity.mjs";

const read = (file) => JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", file), "utf8"));

/**
 * `mode` is the light it starts with, `ui` the window it opens or `null` for the tray, `screen` what
 * the display shows, `close` what closing its window does (by default it quits), and `act` the commands,
 * each with its arguments, that do what no setting brings about.
 */
export const LOADS = {
  "off-compact": { mode: "off", ui: "compact", screen: "still" },
  "off-full": { mode: "off", ui: "full", screen: "still" },
  "off-tray": { mode: "off", ui: null, screen: "still" },
  // Not the same as a start in the tray: this page has been drawn.
  "off-closed": { mode: "off", ui: "full", screen: "still", close: "tray", act: [["plugin:window|close", { label: "main" }]] },
  "ambilight-still": { mode: "ambilight", ui: null, screen: "still" },
  "ambilight-page": { mode: "ambilight", ui: null, screen: "page" },
  "ambilight-film": { mode: "ambilight", ui: null, screen: "film" },
  effect: { mode: "effect", ui: null, screen: "still" },
  solid: { mode: "solid", ui: null, screen: "still" },
  "preview-open": { mode: "ambilight", ui: "compact", screen: "film", act: [["open_preview"]] },
  "preview-closed": { mode: "ambilight", ui: "compact", screen: "film", act: [["open_preview"], ["close_preview"]] },
};

/** Whether the light has to keep changing, because what it follows does. */
export const movesLights = (load) => load.mode === "ambilight" && load.screen !== "still";

/** The settings file for `load`, whose one strip is the WLED device at `address`. */
export function settingsFor(load, address) {
  const file = read("bench-state.json");
  const [state] = Object.values(file);
  state.uiMode = load.ui ?? "compact";
  state.lightingMode.kind = load.mode;
  state.closeAction = load.close ?? state.closeAction;
  state.ledStrips[0].transport.sink.ip = address;
  return file;
}

export const settingsFile = (folder) => path.join(folder, STATE_FILE);
export const argumentsFor = (load) => (load.ui === null ? ["--tray"] : []);
