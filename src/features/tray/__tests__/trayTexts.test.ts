import type { TFunction } from "i18next";
import { beforeAll, describe, expect, it } from "vitest";

import { changeLanguage, i18next, initI18n } from "@/features/i18n/i18n";
import fallback from "@/shared/contracts/trayTextsFallback.json";

import { trayTexts } from "../trayTexts";

const words = () => trayTexts(i18next.t.bind(i18next) as TFunction);

describe("trayTexts", () => {
  beforeAll(() => initI18n("en"));

  // Rust reads the file for a first start, before any page has said a word.
  it("is in English what Rust falls back to", () => {
    expect(words()).toEqual(fallback);
  });

  it("leaves in what Rust fills, wherever the language puts it", async () => {
    await changeLanguage("tr");
    expect(words()).toMatchObject({
      turnOff: "Işıkları Kapat",
      named: "{{mode}} ({{name}})",
      brightness: "Parlaklık (%{{percent}})",
      percent: "%{{percent}}",
      tooltip: "LumaSync · {{mode}}, %{{percent}}",
      tooltipForApp: "LumaSync · {{mode}}, %{{percent}} · açık uygulama için",
      white: "Beyaz {{kelvin}} K",
      colours: { orange: "Turuncu" },
      effects: { fireplace: "Şömine" },
    });
  });
});
