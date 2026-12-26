import type { TFunction } from "i18next";
import { beforeAll, describe, expect, it } from "vitest";

import { i18next, initI18n } from "@/features/i18n/i18n";
import fallback from "@/shared/contracts/trayTextsFallback.json";

import { trayTexts } from "../trayTexts";

const words = () => trayTexts(i18next.t.bind(i18next) as TFunction);

describe("trayTexts", () => {
  beforeAll(() => initI18n("en"));

  // Rust reads the file for a first start, before any page has said a word.
  it("is in English what Rust falls back to", () => {
    expect(words()).toEqual(fallback);
  });
});
