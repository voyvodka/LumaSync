import { expect, it } from "vitest";

import de from "@/locales/de/setup";
import en from "@/locales/en/setup";
import fr from "@/locales/fr/setup";
import tr from "@/locales/tr/setup";

// The yes outlives the press: the question once said only what could happen now.
it.each(Object.entries({ en, tr, de, fr }))("says in %s, in two sentences, that LumaSync opens the board from then on", (_language, { unknown }) => {
  const sentences = unknown?.why?.split(/(?<=\.) /);
  expect(sentences).toHaveLength(2);
  expect(sentences?.[1]).toMatch(/^LumaSync /);
});
