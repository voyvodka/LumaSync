/**
 * i18n.ts — i18next runtime initialisation
 *
 * Initialises i18next with:
 *  - Only the active language's catalogue, with English beside one that may have gaps;
 *    another is fetched when the user switches (see docs/architecture/languages.md)
 *  - English as the fallback language
 *  - No automatic language detection (first-launch language is resolved
 *    by `languagePolicy.resolveInitialLanguage()`)
 *
 * Usage:
 *   import { initI18n } from './i18n';
 *   await initI18n('en');  // pass resolved language from languagePolicy
 */

import i18next, { type ResourceLanguage } from "i18next";
import { initReactI18next } from "react-i18next";

import { I18N_DEFAULT_NS, I18N_NAMESPACES } from "./namespaces";

/** Languages with a shipped locale bundle, in the order of the list in Settings: by their own names. */
export const I18N_SUPPORTED_LANGUAGES = ["de", "en", "fr", "tr"] as const;
export type I18nLanguage = (typeof I18N_SUPPORTED_LANGUAGES)[number];

/** Endonyms — a language names itself, so the picker reads to its own speaker
 * whatever locale the interface is currently in. */
export const I18N_LANGUAGE_NAMES: Record<I18nLanguage, string> = {
  de: "Deutsch",
  en: "English",
  fr: "Français",
  tr: "Türkçe",
};

/** The fallback language, and the first one where the system speaks none of them (see `languagePolicy`). */
export const I18N_DEFAULT_LANGUAGE: I18nLanguage = "en";

// One chunk per language.
const LOCALE_LOADERS: Record<I18nLanguage, () => Promise<ResourceLanguage>> = {
  de: () => import("@/locales/de").then((m) => m.default),
  en: () => import("@/locales/en").then((m) => m.default),
  fr: () => import("@/locales/fr").then((m) => m.default),
  tr: () => import("@/locales/tr").then((m) => m.default),
};

/** Key parity between these is a CI gate, so neither needs English beside it. Any other may lack a text. */
const COMPLETE_LANGUAGES: readonly I18nLanguage[] = ["en", "tr"];

const neededFor = (language: I18nLanguage): I18nLanguage[] =>
  COMPLETE_LANGUAGES.includes(language) ? [language] : [language, I18N_DEFAULT_LANGUAGE];

function toSupportedLanguage(language: string): I18nLanguage {
  return (I18N_SUPPORTED_LANGUAGES as readonly string[]).includes(language)
    ? (language as I18nLanguage)
    : I18N_DEFAULT_LANGUAGE;
}

async function ensureLanguageLoaded(language: I18nLanguage): Promise<void> {
  const absent = neededFor(language).filter((needed) => !i18next.hasResourceBundle(needed, I18N_DEFAULT_NS));
  await Promise.all(
    absent.map(async (needed) => {
      for (const [namespace, bundle] of Object.entries(await LOCALE_LOADERS[needed]())) {
        i18next.addResourceBundle(needed, namespace, bundle, true, true);
      }
    }),
  );
}

/**
 * Initialise i18next with the resolved starting language.
 *
 * @param language - Language resolved by `resolveInitialLanguage()`.
 *                   Defaults to `"en"` if not provided (safe fallback).
 */
export async function initI18n(language: string = I18N_DEFAULT_LANGUAGE): Promise<void> {
  // Guard: if i18next is already initialised (HMR / double-call), skip.
  if (i18next.isInitialized) return;

  const lng = toSupportedLanguage(language);
  const catalogues = await Promise.all(neededFor(lng).map(async (needed) => [needed, await LOCALE_LOADERS[needed]()] as const));

  await i18next.use(initReactI18next).init({
    lng,
    fallbackLng: I18N_DEFAULT_LANGUAGE,

    resources: Object.fromEntries(catalogues),

    defaultNS: I18N_DEFAULT_NS,
    ns: [...I18N_NAMESPACES],
    // fallbackNS deliberately unset: a missing key must reach missingKeyHandler
    // rather than being silently rescued from a sibling namespace.

    // Missing key handling: log in dev, show English fallback in production.
    // i18next calls the handler only with `saveMissing` on.
    saveMissing: import.meta.env.DEV,
    missingKeyHandler: (lngs, ns, key) => {
      console.warn(`[i18n] Missing key: ${ns}:${key} for lngs:`, lngs);
    },

    // Disable interpolation escaping — React handles XSS
    interpolation: {
      escapeValue: false,
    },

    // No automatic detection — we use languagePolicy for explicit control
    detection: undefined,
  });

  syncDocumentLanguage();
}

/**
 * Keeps `<html lang>` on the language actually being rendered.
 *
 * `index.html` ships `lang="en"` and nothing updated it, so the whole Turkish
 * UI was announced to a screen reader as English — it applies English
 * pronunciation rules to Turkish text, which is the difference between
 * understandable and not. Hooked to `languageChanged` rather than written at
 * each call site so the runtime switch and the boot path cannot diverge.
 */
function syncDocumentLanguage(): void {
  const apply = (lang: string) => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = lang;
    }
  };
  apply(i18next.resolvedLanguage ?? i18next.language ?? I18N_DEFAULT_LANGUAGE);
  i18next.on("languageChanged", apply);
}

/**
 * Change the active language at runtime. The catalogue loads first: switching
 * before it is in would render raw keys until it arrived.
 */
export async function changeLanguage(lang: I18nLanguage): Promise<void> {
  await ensureLanguageLoaded(lang);
  await i18next.changeLanguage(lang);
}

export { i18next };
