// The languages beside the English and Turkish pair: what in them is wrong, what is not translated
// yet, and what was translated from an English text that has changed since.
import { createHash } from "node:crypto";

const PLURAL = /_(zero|one|two|few|many|other)$/;

/** Every text of a language as "ns:path" and its words. */
export function flattenTexts(namespaces) {
  const out = new Map();
  const walk = (node, path) => {
    for (const [key, value] of Object.entries(node)) {
      const at = path.endsWith(":") ? path + key : `${path}.${key}`;
      if (value !== null && typeof value === "object") walk(value, at);
      else out.set(at, value);
    }
  };
  for (const [ns, tree] of Object.entries(namespaces)) walk(tree, `${ns}:`);
  return out;
}

export const fingerprint = (text) => createHash("sha256").update(text).digest("hex").slice(0, 8);

/** The forms counted things take in a language, and how many numbers each stands for. Up to 1000: French has a form
 *  for a million, which nothing here counts. */
function pluralForms(language) {
  const rules = new Intl.PluralRules(language);
  const forms = new Map();
  for (let n = 0; n <= 1000; n++) forms.set(rules.select(n), (forms.get(rules.select(n)) ?? 0) + 1);
  return forms;
}

const marks = (text) => (text.match(/\{\{\s*\w+\s*\}\}|<\/?\w+>/g) ?? []).map((mark) => mark.replace(/\s/g, "")).sort();

/** A sign that may not start a line stands behind a no-break space: "80 %" in both, and French " :", " ?", "« »". */
function looseSpace(language, text) {
  if (["de", "fr"].includes(language) && / %/.test(text)) return "%";
  if (language !== "fr") return null;
  return / [:;?!»]/.exec(text)?.[0].trim() ?? (text.includes("« ") ? "«" : null);
}

/**
 * @param {string} language
 * @param {Map<string, string>} english
 * @param {Map<string, string>} texts
 * @param {Record<string, string>} translatedFrom the English each text was translated from, by fingerprint
 */
export function readAddedLanguage(language, english, texts, translatedFrom) {
  const problems = [];
  const forms = pluralForms(language);
  const counted = (key) => english.has(key.replace(PLURAL, "_other"));
  for (const [key, text] of texts) {
    const isForm = PLURAL.test(key) && counted(key);
    const other = isForm ? english.get(key.replace(PLURAL, "_other")) : undefined;
    const source = english.get(key) ?? other;
    if (source === undefined) {
      problems.push(`${key} is no text of the app`);
      continue;
    }
    if (text.trim() === "") problems.push(`${key} is empty: leave it out to read in English`);
    // "1 LED" may leave the number out where the form is for 1 alone. French counts none as one, so there it stays.
    const oneNumber = isForm && forms.get(PLURAL.exec(key)[1]) === 1;
    const kept = (from) => marks(from).filter((mark) => !(oneNumber && mark === "{{count}}")).join(" ");
    const wanted = kept(other ?? source);
    if (kept(text) !== wanted) problems.push(`${key} holds other placeholders or tags than the English: "${kept(text)}" for "${wanted}"`);
    const sign = looseSpace(language, text);
    if (sign) problems.push(`${key}: "${sign}" needs a no-break space (U+00A0) beside it, not "${text}"`);
  }

  const missing = [...english.keys()].flatMap((key) => {
    if (!PLURAL.test(key) || !counted(key)) return texts.has(key) ? [] : [key];
    // Each group once, in the forms of this language rather than English's two.
    if (!key.endsWith("_other")) return [];
    return [...forms.keys()].map((form) => key.replace(PLURAL, `_${form}`)).filter((form) => !texts.has(form));
  });
  const outdated = [...english].filter(([key, text]) => texts.has(key) && translatedFrom[key] !== fingerprint(text)).map(([key]) => key);
  return { problems, missing, outdated };
}

