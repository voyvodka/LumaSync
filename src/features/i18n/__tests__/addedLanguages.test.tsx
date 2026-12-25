import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TFunction } from "i18next";
import { beforeAll, describe, expect, it } from "vitest";

import { ShortcutsHelp } from "@/features/room-map/ui/ShortcutsHelp";
import { trayTexts } from "@/features/tray/trayTexts";
import { LIGHT_VIEW } from "@/features/lights/model/lightState";
import { formatNumber } from "@/shared/lib/formatNumber";
import { lowerFirst } from "@/shared/lib/lowerFirst";

import { changeLanguage, i18next, initI18n } from "../i18n";

const t = i18next.t.bind(i18next) as TFunction;
const NBSP = "\u00a0";

describe("German and French", () => {
  beforeAll(() => initI18n("de"));

  it.each([
    ["de", "0 Lampen", "1 Lampe", "2 Lampen"],
    // French counts none as one.
    ["fr", "0 lampe", "1 lampe", "2 lampes"],
  ] as const)("counts as %s does", async (language, none, one, two) => {
    await changeLanguage(language);
    expect([0, 1, 2].map((count) => t("hue:areas.lights", { count }))).toEqual([none, one, two]);
  });

  it.each(["de", "fr"] as const)("writes numbers and percent the way %s does", async (language) => {
    await changeLanguage(language);
    expect(formatNumber(4.4, 1)).toBe("4,4");
    expect(t("common:percent", { value: 80 })).toBe(`80${NBSP}%`);
  });

  it.each([
    ["de", { turnOff: "Lichter ausschalten", tooltip: `LumaSync · {{mode}}, {{percent}}${NBSP}%`, white: "Weiß {{kelvin}} K" }],
    ["fr", { turnOff: "Éteindre les lumières", tooltip: `LumaSync · {{mode}}, {{percent}}${NBSP}%`, white: "Blanc {{kelvin}} K" }],
  ] as const)("hands the tray its words in %s, with Rust's places left in", async (language, words) => {
    await changeLanguage(language);
    expect(trayTexts(t)).toMatchObject(words);
  });

  it.each([
    ["de", "Strg"],
    ["fr", "Ctrl"],
  ] as const)("names the keys as a %s keyboard prints them", async (language, ctrl) => {
    await changeLanguage(language);
    render(<ShortcutsHelp />);
    await userEvent.click(screen.getByRole("button"));
    expect(screen.getAllByText(ctrl).length).toBeGreaterThan(0);
  });

  // `lowerFirst` puts these words inside a line, where a German noun keeps its capital.
  it("begins no German word for a light's state with a noun", async () => {
    await changeLanguage("de");
    const words = Object.values(LIGHT_VIEW).map(({ word }) => t(word));
    const inLine = ["an", "aus", "nicht", "kein", "keine", "bereit", "verbindet…", "wartet…", "neu", "anderswo", "braucht", "gestoppt", "abgebrochen"];
    expect(words.filter((word) => !inLine.includes(lowerFirst(word, "de").split(" ")[0]!))).toEqual([]);
  });
});
