import { beforeEach, describe, expect, it, vi } from "vitest";

import type { UIMode } from "@/shared/contracts/shell";

beforeEach(() => {
  sessionStorage.clear();
});

/** The page's modules as a reload starts them. */
async function page() {
  vi.resetModules();
  const [errand, launch] = await Promise.all([import("../windowErrand"), import("../launchShow")]);
  return { ...errand, ...launch };
}

describe("an errand", () => {
  it("outlasts a reload of the page, and ends when it is over", async () => {
    const before = await page();
    before.markLaunchPlaced();
    before.noteErrand(true);
    expect((await page()).openingMode({ uiMode: "compact" })).toEqual({ mode: "full", errand: true });

    before.noteErrand(false);
    expect((await page()).openingMode({ uiMode: "compact" })).toEqual({ mode: "compact", errand: false });
  });

  it.each<UIMode>(["compact", "full"])("is none of a launch's: that opens the saved %s window", async (uiMode) => {
    (await page()).noteErrand(true);
    // Placed is set once per launch; without it the window has the size it was created with.
    expect((await page()).openingMode({ uiMode })).toEqual({ mode: uiMode, errand: false });
  });

  it("knows a compact window that is not the saved one either, over a reload and not over a launch", async () => {
    const before = await page();
    before.noteKeptCompact();
    expect((await page()).openingMode({ uiMode: "full" })).toEqual({ mode: "full", errand: false });
    before.markLaunchPlaced();
    expect((await page()).openingMode({ uiMode: "full" })).toEqual({ mode: "compact", errand: false });
    before.noteErrand(false);
    expect((await page()).openingMode({ uiMode: "full" })).toEqual({ mode: "full", errand: false });
  });

  it("opens compact where nothing is saved", async () => {
    expect((await page()).openingMode({})).toEqual({ mode: "compact", errand: false });
  });

  it("does not break the page with no storage to keep it in", async () => {
    const { noteErrand, openingMode, markLaunchPlaced } = await page();
    markLaunchPlaced();
    const refuse = () => {
      throw new Error("denied");
    };
    vi.stubGlobal("sessionStorage", { getItem: refuse, setItem: refuse, removeItem: refuse });
    noteErrand(true);
    expect(openingMode({ uiMode: "compact" })).toEqual({ mode: "compact", errand: false });
    noteErrand(false);
    vi.unstubAllGlobals();
  });
});
