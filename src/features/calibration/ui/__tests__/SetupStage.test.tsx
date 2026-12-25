import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import en from "@/locales/en/calibration";
import tr from "@/locales/tr/calibration";
import { draftFromCounts } from "../../model/ledLayout";
import { SetupStage } from "../SetupStage";

const words = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key.replace("calibration:", "").split(".").reduce<unknown>((at, part) => (at as Record<string, unknown>)[part], words.current),
  }),
}));

function renderStage(gap: number) {
  const onStandToggle = vi.fn<(on: boolean) => void>();
  render(
    <SetupStage
      draft={draftFromCounts({ top: 40, right: 20, bottom: 40, left: 20 }, gap)}
      start={{ led: { edge: "top", k: 0 }, direction: "cw" }}
      display={{ width: 1920, height: 1080 }}
      empty={false}
      onCount={() => {}}
      onEdgeToggle={() => {}}
      onStandToggle={onStandToggle}
      onChain={() => {}}
      onPickLed={() => {}}
      onPickCorner={() => {}}
      onPickEnd={() => {}}
    />,
  );
  return onStandToggle;
}

describe("SetupStage", () => {
  afterEach(() => {
    words.current = null;
  });

  // Voice control presses a button by the words on it, so its name has to hold them.
  it.each([
    ["en", en, "Stand gap", "Add stand gap"],
    ["tr", tr, "Ayak boşluğu", "Ayak boşluğu ekle"],
  ])("says in words what the stand's button adds (%s)", (_lang, locale, shown, name) => {
    words.current = locale;
    const onStandToggle = renderStage(0);
    const add = screen.getByRole("button", { name });
    expect(add).toHaveTextContent(`+ ${shown}`);
    fireEvent.click(add);
    expect(onStandToggle).toHaveBeenCalledWith(true);
  });

  it("offers no stand where one stands", () => {
    words.current = en;
    renderStage(8);
    expect(screen.queryByRole("button", { name: "Add stand gap" })).toBeNull();
  });
});
