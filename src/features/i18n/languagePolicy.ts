/**
 * A first launch starts in the system's language when it is one LumaSync speaks, and keeps it from
 * then on. On any other system it starts in English and names no language, so one added later can
 * still be offered to who never chose. An install that saved other things but no language has been
 * in English all along, so it stays there; only the user moves it.
 */

import { shellStore } from "../persistence/shellStore";
import { SHELL_STATE_SCHEMA_VERSION, type ShellState } from "@/shared/contracts/shell";
import { I18N_DEFAULT_LANGUAGE, I18N_SUPPORTED_LANGUAGES, type I18nLanguage } from "./i18n";

/** The language to start in: the saved one, a first launch's (see above), else English. */
export async function resolveInitialLanguage(
  load: () => Promise<ShellState> = () => shellStore.load(),
): Promise<I18nLanguage> {
  try {
    const state = await load();
    if (isSupportedLanguage(state.language)) return state.language;
    if (await shellStore.isFirstLaunch()) {
      const language = systemLanguage();
      // Not waited for: the window opens in it either way. The version even without a language, or the
      // next read takes the new file for one from before versions were kept.
      shellStore.save({ schemaVersion: SHELL_STATE_SCHEMA_VERSION, ...(language && { language }) }).catch((err: unknown) => {
        console.error("[LumaSync] the first launch's save failed:", err);
      });
      return language ?? I18N_DEFAULT_LANGUAGE;
    }
  } catch (err) {
    // Non-fatal: store unavailable (e.g., dev mode without Tauri runtime)
    // Fall through to English default.
    console.error("[LumaSync] language load from shell store failed; using default:", err);
  }
  return I18N_DEFAULT_LANGUAGE;
}

function systemLanguage(): I18nLanguage | null {
  const base = navigator.language.split("-")[0]?.toLowerCase();
  return isSupportedLanguage(base) ? base : null;
}

function isSupportedLanguage(value: unknown): value is I18nLanguage {
  return typeof value === "string" && (I18N_SUPPORTED_LANGUAGES as readonly string[]).includes(value);
}
