import { describe, expect, it } from "vitest";

import {
  FULL_SCREEN_ROW,
  type AppLight,
  type AppLightsSnapshot,
  type AppMatch,
  type OpenApp,
  type OpenAppList,
  type RefusedAppLight,
  type StoredAppRule,
} from "../appLight";
import { LIGHTING_MODE_KIND } from "../mode";
import type { ShellState } from "../shell";
import fixture from "./fixtures/appRules.json";

type KeysOf<T> = T extends unknown ? keyof T : never;

/** Each key is spelled once here, so one that is added to the contract without a case fails. */
const MATCH_KEYS: Record<KeysOf<AppMatch>, true> = { appId: true, package: true, file: true, folder: true };
const LIGHT_KEYS: Record<KeysOf<AppLight>, true> = { sceneId: true, kind: true };
const RULE_KEYS: Record<KeysOf<StoredAppRule>, true> = { id: true, match: true, name: true, ...LIGHT_KEYS };
const APP_KEYS: Record<keyof OpenApp, true> = { match: true, name: true };
const SAID_KEYS: Record<keyof AppLightsSnapshot, true> = { revision: true, on: true, refused: true };
const REFUSED_KEYS: Record<keyof RefusedAppLight, true> = { row: true, why: true };
const LIST_KEYS: Record<keyof OpenAppList, true> = { supported: true, apps: true };

const states = fixture.saved.map((entry) => entry.state as Partial<ShellState>);
const rules = states.flatMap((state) => state.appRules ?? []);
const matches = [...rules, ...fixture.openApps.apps].map((entry) => entry.match);
const keysOf = (entries: object[]) => new Set(entries.flatMap((entry) => Object.keys(entry)));

/** Rust reads the same file (`src-tauri/src/app_light/saved/tests.rs`). */
describe("the shared rules of the light of an app", () => {
  it("has every way an app is known and every way to say its light", () => {
    expect(keysOf(matches)).toEqual(new Set(Object.keys(MATCH_KEYS)));
    expect(keysOf(rules)).toEqual(new Set(Object.keys(RULE_KEYS)));
  });

  it("knows an app one way at a time and gives it one light", () => {
    for (const match of matches) expect([["appId"], ["package"], ["file", "folder"]]).toContainEqual(Object.keys(match));
    for (const rule of rules) expect(Object.keys(LIGHT_KEYS).filter((key) => key in rule)).toHaveLength(1);
  });

  it("names only scenes the same state holds and kinds there are", () => {
    for (const state of states) {
      const lights = [...(state.appRules ?? []), ...(state.fullScreenRule ? [state.fullScreenRule] : [])];
      for (const light of lights) {
        if ("sceneId" in light) expect(state.scenes?.map((scene) => scene.id)).toContain(light.sceneId);
        else expect(Object.values(LIGHTING_MODE_KIND)).toContain(light.kind);
      }
    }
  });

  it("says of a row whose light is on, and names the one without an entry", () => {
    const { refused, ...said } = fixture.appLights;
    expect(Object.keys({ ...said, refused }).sort()).toEqual(Object.keys(SAID_KEYS).sort());
    expect(Object.keys(refused).sort()).toEqual(Object.keys(REFUSED_KEYS).sort());
    expect(refused.row).toBe(FULL_SCREEN_ROW);
  });

  it("sends every field of the list of open apps", () => {
    expect(Object.keys(fixture.openApps).sort()).toEqual(Object.keys(LIST_KEYS).sort());
    for (const app of fixture.openApps.apps) expect(Object.keys(app).sort()).toEqual(Object.keys(APP_KEYS).sort());
  });
});
