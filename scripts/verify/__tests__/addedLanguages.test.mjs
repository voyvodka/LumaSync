import { describe, expect, it } from "vitest";

import { fingerprint, flattenTexts, readAddedLanguage } from "../lib/addedLanguages.mjs";

const english = flattenTexts({
  lights: { title: "Lights", lit: "{{name}} is <b>lit</b>", share: "{{percent}}%", count_one: "{{count}} light", count_other: "{{count}} lights" },
});
const from = Object.fromEntries([...english].map(([key, text]) => [key, fingerprint(text)]));
const read = (language, lights, translatedFrom = from) => readAddedLanguage(language, english, flattenTexts({ lights }), translatedFrom);

const FRENCH = { title: "Lumières", lit: "{{name}} est <b>allumé</b>", share: "{{percent}}\u00a0%", count_one: "{{count}} lumière", count_other: "{{count}} lumières" };

describe("a language beside English and Turkish", () => {
  it("has nothing to say about a complete one", () => {
    expect(read("fr", FRENCH)).toEqual({ problems: [], missing: [], outdated: [] });
  });

  it("lists a text that is missing, and one whose English changed, without calling either wrong", () => {
    const { title: _, ...rest } = FRENCH;
    expect(read("fr", rest, { ...from, "lights:lit": "00000000" })).toEqual({ problems: [], missing: ["lights:title"], outdated: ["lights:lit"] });
  });

  it("asks for the plural forms of the language, not for English's two", () => {
    const polish = { ...FRENCH, share: "{{percent}}%", count_few: "{{count}} światła" };
    expect(read("pl", polish)).toEqual({ problems: [], missing: ["lights:count_many"], outdated: [] });
  });

  it.each([
    ["a text the app has not", { gone: "Weg" }, "is no text of the app"],
    ["a lost placeholder", { lit: "<b>allumé</b>" }, "other placeholders"],
    ["a lost tag", { lit: "{{name}} est allumé" }, "other placeholders"],
    ["an empty text", { title: "" }, "is empty"],
    ["a percent sign that can start a line", { share: "{{percent}} %" }, "no-break space"],
    ["a colon that can start a line", { title: "Lumières : toutes" }, "no-break space"],
    ["a quotation mark that can end a line", { title: "« Lumières\u00a0»" }, "no-break space"],
  ])("calls %s wrong", (_name, change, said) => {
    const { problems } = read("fr", { ...FRENCH, ...change });
    expect(problems).toEqual([expect.stringContaining(said)]);
  });

  it("lets a form leave its number out only where it counts nothing but that number", () => {
    // French counts none as one, so a typed 1 would stand for 0 as well.
    expect(read("fr", { ...FRENCH, count_one: "1 lumière" }).problems).toEqual([expect.stringContaining("lights:count_one holds other placeholders")]);
    expect(read("de", { ...FRENCH, count_one: "1 Licht" }).problems).toEqual([]);
    expect(read("de", { ...FRENCH, count_other: "Lichter" }).problems).toEqual([expect.stringContaining("lights:count_other holds other placeholders")]);
  });
});
