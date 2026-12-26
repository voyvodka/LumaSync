import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { EDIT_STAGES, type EditStage } from "../../model/editStage";
import { LOOKING, ShortcutsHelp } from "../ShortcutsHelp";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const open = (from: EditStage | typeof LOOKING) => {
  render(<ShortcutsHelp from={from} />);
  fireEvent.click(screen.getByRole("button", { name: "roomMap:shortcuts.title" }));
  return screen.getByRole("dialog", { name: "roomMap:shortcuts.title" });
};
const rows = (from: EditStage | typeof LOOKING) => {
  const labels = Array.from(open(from).querySelectorAll("dt"), (row) => row.textContent!.replace("roomMap:shortcuts.", ""));
  cleanup();
  return labels;
};
const EVERY = Object.values(EDIT_STAGES);

describe("ShortcutsHelp", () => {
  it("names each view's own drags and turns there alone", () => {
    const own = ["raise", "turn", "zoomOrCloser", "pan", "boxSelect", "above"];
    const named = Object.fromEntries(EVERY.map((from) => [from, rows(from).filter((label) => own.includes(label))]));
    expect(new Set(named.room)).toEqual(new Set(["raise", "turn", "zoomOrCloser", "above"]));
    expect(new Set(named.above)).toEqual(new Set(["pan", "boxSelect", "above"]));
    // Where no 3D can be drawn there is nowhere else to go.
    expect(new Set(named.flat)).toEqual(new Set(["pan", "boxSelect"]));
  });

  it("names the camera's drags alone where the room is only looked at", () => {
    expect(rows(LOOKING)).toEqual(["turn", "zoomOrCloser", "letGo"]);
  });

  it("names everywhere what works everywhere", () => {
    for (const from of EVERY) expect(rows(from)).toEqual(expect.arrayContaining(["nextPoint", "raisePoint", "addToSelection", "freeDrag"]));
  });

  it("is fifteen rows at the most, which the smallest window holds without a scroll", () => {
    for (const from of EVERY) expect(rows(from).length).toBeLessThanOrEqual(15);
  });

  it("draws every key as its own cap", () => {
    const undo = within(open("above")).getByText("roomMap:shortcuts.undo").parentElement!;
    expect(Array.from(undo.querySelectorAll("kbd"), (key) => key.textContent)).toEqual(["common:keys.ctrl", "Z"]);
  });
});
