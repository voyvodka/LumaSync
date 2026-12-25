/**
 * The apps of the mock's desktop and the light one of them has: what `src-tauri/src/app_light/` knows. No
 * app comes to the front by itself in a browser tab, so the panel says which one opens and closes.
 */

import { APP_LIGHT_EVENTS, FULL_SCREEN_ROW, type AppLight, type AppLightsSnapshot, type OpenAppList } from "../src/shared/contracts/appLight";
import type { LightingModeConfig } from "../src/shared/contracts/mode";
import { emitMockEvent } from "./events";
import { getWorld, mutate } from "./state";

export interface MockApps extends Omit<AppLightsSnapshot, "revision"> {
  /** `false` is Wayland. */
  supported: boolean;
  open: OpenAppList["apps"];
  /** What the user had before the light that is on. */
  before: { mode: LightingModeConfig; brightness: number; level: number | null } | null;
}

export const NO_APPS: MockApps = { supported: true, open: [], on: null, refused: null, before: null };

export const appsWorld = (): MockApps => getWorld().apps ?? NO_APPS;

let revision = 0;

export function appLightsSnapshot(): AppLightsSnapshot {
  const { on, refused } = appsWorld();
  return { revision, on, refused };
}

/** Says of the rows what `change` makes of them, to the list as well. */
export function sayOfApps(change: Partial<MockApps>): void {
  mutate((w) => {
    w.apps = { ...NO_APPS, ...w.apps, ...change };
  });
  revision += 1;
  void emitMockEvent(APP_LIGHT_EVENTS.CHANGED, appLightsSnapshot());
}

/** The rows that can have a light, by the name the list shows. */
export function appRows(): { row: string; name: string; light: AppLight }[] {
  const { appRules = [], fullScreenRule } = getWorld().shellState;
  return [
    ...appRules.map((rule) => ({ row: rule.id, name: rule.name, light: rule })),
    ...(fullScreenRule ? [{ row: FULL_SCREEN_ROW, name: "Any other, full screen", light: fullScreenRule }] : []),
  ];
}
