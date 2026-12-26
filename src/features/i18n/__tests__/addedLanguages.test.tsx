import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TFunction } from "i18next";
import { beforeAll, describe, expect, it } from "vitest";

import { ShortcutsHelp } from "@/features/room-map/ui/ShortcutsHelp";
import { trayTexts } from "@/features/tray/trayTexts";
import { LIGHT_VIEW } from "@/features/lights/model/lightState";
import { resources } from "@/locales";
import { formatNumber } from "@/shared/lib/formatNumber";
import { lowerFirst } from "@/shared/lib/lowerFirst";

import { changeLanguage, i18next, initI18n } from "../i18n";

const t = i18next.t.bind(i18next) as TFunction;
const NBSP = "\u00a0";
const allTexts = (node: unknown): string[] => (typeof node === "string" ? [node] : Object.values(node as object).flatMap(allTexts));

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
    const inLine = ["an", "aus", "nicht", "kein", "keine", "bereit", "einfarbig", "verbindet…", "wartet…", "neu", "anderswo", "braucht", "gestoppt", "abgebrochen"];
    expect(words.filter((word) => !inLine.includes(lowerFirst(word, "de").split(" ")[0]!))).toEqual([]);
  });

  // "Leer steht er auf dem Tisch" stands the screen on the desk empty: the adjective goes to the subject after it.
  it.each([
    ["de", /(^|[.;:] )(leer|ausgeschaltet) /i],
    ["fr", /(^|[.;:]\s)(vide|désactivée?),/i],
  ] as const)("says in %s what is empty or off, never with a bare adjective", (language, bare) => {
    const texts = allTexts(resources[language]);
    expect(texts.length).toBeGreaterThan(1000);
    expect(texts.filter((text) => bare.test(text))).toEqual([]);
  });

  it.each(["de", "fr"] as const)("has no verb for the names in the %s notice of a failed stop, which are one or two", async (language) => {
    await changeLanguage(language);
    for (const key of ["shell:notices.messages.stopFailed", "shell:notices.messages.stopFailedUsb"] as const) {
      expect(t(key, { targets: "USB, Hue" })).toMatch(/^USB, Hue\s?: /);
    }
  });

  it("asks in French whether to leave without saving, with a button for each answer that says which it is", async () => {
    await changeLanguage("fr");
    expect(t("calibration:overlay.keepEditing")).toContain("modification");
    expect(t("calibration:overlay.discard")).toContain("Ne pas enregistrer");
    expect(t("calibration:overlay.unsavedDescription")).toContain("sans les enregistrer");
  });

  it.each(["de", "fr"] as const)("quotes the %s word of the choice in the hint of what Off does to Hue", async (language) => {
    await changeLanguage(language);
    const word = { de: "Wie vorher", fr: "Comme avant" }[language];
    expect(t("hue:offBehavior.restore")).toBe(word);
    expect(t("hue:offBehavior.description")).toContain(word);
  });
});
