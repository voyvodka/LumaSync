// What the whole app is measured doing, and the settings that make it start that way.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { STATE_FILE } from "./identity.mjs";

const read = (file) => JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", file), "utf8"));

const TWIN_DREW = "twin drew its first frame";

/**
 * `mode` is the light it starts with, `ui` the window it opens or `null` for the tray, `screen` what
 * the display shows, `close` what closing its window does (by default it quits), `act` the commands,
 * each with its arguments and the window allowed to call it, and `press` the button, that do what no
 * setting brings about. What `shows` finds has to be on the page while it is measured, and what `logs`
 * says has to be in the app's log before.
 */
export const LOADS = {
  "off-compact": { mode: "off", ui: "compact", screen: "still" },
  "off-full": { mode: "off", ui: "full", screen: "still" },
  "room-3d": {
    mode: "off",
    ui: "full",
    screen: "still",
    room: true,
    press: '[data-testid="section-tab-room-map"]',
    shows: '[data-testid="room-view-3d"] canvas',
  },
  "off-tray": { mode: "off", ui: null, screen: "still" },
  // Not the same as a start in the tray: this page has been drawn.
  "off-closed": { mode: "off", ui: "full", screen: "still", close: "tray", act: [["plugin:window|close", { label: "main" }]] },
  "ambilight-still": { mode: "ambilight", ui: null, screen: "still" },
  "ambilight-page": { mode: "ambilight", ui: null, screen: "page" },
  "ambilight-film": { mode: "ambilight", ui: null, screen: "film" },
  effect: { mode: "effect", ui: null, screen: "still" },
  solid: { mode: "solid", ui: null, screen: "still" },
  "preview-open": { mode: "ambilight", ui: "compact", screen: "film", logs: TWIN_DREW, act: [["open_preview"]] },
  "preview-closed": {
    mode: "ambilight",
    ui: "compact",
    screen: "film",
    logs: TWIN_DREW,
    act: [["open_preview"], ["close_preview", {}, "led-control-popup-"]],
  },
};

/** Whether the light has to keep changing, because what it follows does. */
export const movesLights = (load) => load.mode === "ambilight" && load.screen !== "still";

/** Whether something has to be done in its page, over the page's debugging port. */
export const needsPage = (load) => load.act !== undefined || load.press !== undefined;

/** Why these loads cannot be measured with the rights this script has, or `null`. WebView2 takes no
 *  arguments from the environment in a program with administrator rights, so the port never opens. */
export function refusalFor(names, elevated) {
  const unreachable = names.filter((name) => needsPage(LOADS[name]));
  if (!elevated || unreachable.length === 0) return null;
  const others = names.filter((name) => !unreachable.includes(name)).map((name) => `--only ${name}`);
  const without = others.length === 0 ? "" : `, or leave them out with ${others.join(" ")}`;
  return `refused: with administrator rights the page of ${unreachable.join(", ")} cannot be reached; use an ordinary terminal${without}`;
}

/** The settings file for `load`, whose one strip is the WLED device at `address`. */
export function settingsFor(load, address) {
  const file = read("bench-state.json");
  const [state] = Object.values(file);
  state.uiMode = load.ui ?? "compact";
  state.lightingMode.kind = load.mode;
  state.closeAction = load.close ?? state.closeAction;
  if (load.room) state.roomMap = read("bench-room.json");
  state.ledStrips[0].transport.sink.ip = address;
  return file;
}

export const settingsFile = (folder) => path.join(folder, STATE_FILE);
export const argumentsFor = (load) => (load.ui === null ? ["--tray"] : []);
