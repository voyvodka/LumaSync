import { describe, expect, it } from "vitest";

import { isLetGo, LIGHT_VIEW, lightViewOf } from "@/features/lights/model/lightState";
import en from "@/locales/en/tray";
import { LIGHT_REASON, LIGHT_STATE, type LightRow } from "@/shared/contracts/lights";
import { TRAY_LIGHT_WORDS } from "@/shared/contracts/shell";

import fixture from "./fixtures/trayWords.parity.json";

type Row = Pick<LightRow, "brand" | "on" | "state" | "reason">;
const cases = fixture.cases as (Row & { word: string | null })[];

/** What the window says of it: `null` for a light that is well or on its way. */
function inTheWindow(row: Row): string | null {
  // The user let go of it, or connected another in its place: nobody has to be told.
  if (isLetGo(row)) return null;
  const view = lightViewOf(row);
  // "Connecting…" can go on for hours over a stream that dropped, and "unreachable" is only known while the
  // bridge is asked: from the tray both are a light that is not connected.
  if (view === LIGHT_VIEW.unreachable || (row.state === LIGHT_STATE.SILENT && view === LIGHT_VIEW.connecting)) return "notConnected";
  // The menu has one line and no page behind it, so it says what comes of a missing permission and not whose it is.
  if (view === LIGHT_VIEW.needsPermission) return row.reason === LIGHT_REASON.UNHEARD ? "notConnected" : "openFailed";
  if (view === LIGHT_VIEW.noLeds) return "leds";
  // A layout with no strip to it: Devices alone lists that.
  // Nor one of a brand this build does not offer, about which the user can do nothing.
  if (view.tone !== "fault" || view === LIGHT_VIEW.noController || view === LIGHT_VIEW.notSupported) return null;
  return Object.entries(LIGHT_VIEW).find(([, one]) => one === view)?.[0] ?? "";
}

describe("trayWords.parity.json", () => {
  it.each(cases)("has $brand $state $reason as the windows have it", ({ word, ...row }) => {
    expect(inTheWindow(row)).toBe(word);
  });

  it("holds every state and every reason, for a strip and for Hue, and every word", () => {
    for (const brand of ["lumasync", "hue"]) {
      const own = cases.filter((row) => row.brand === brand);
      expect(new Set(own.map(({ state }) => state))).toEqual(new Set(Object.values(LIGHT_STATE)));
      expect(new Set(own.flatMap(({ reason }) => reason ?? []))).toEqual(new Set(Object.values(LIGHT_REASON)));
    }
    const said = new Set(cases.flatMap(({ word }) => (word === null || word === "leds" ? [] : [word])));
    expect(said).toEqual(new Set(TRAY_LIGHT_WORDS));
    expect(new Set(Object.keys(en.trouble.words))).toEqual(said);
  });
});
