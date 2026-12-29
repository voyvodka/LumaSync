import type { ComponentType } from "react";

import { AppLights } from "@/features/app-light/ui/AppLights";
import type { TranslationKey } from "@/features/i18n/catalogue";
import type { PreferenceKey } from "@/features/persistence/preferences";
import { Schedule } from "@/features/schedule/ui/Schedule";
import { detectOsName, type OsName } from "@/shared/lib/issueReport";
import type { SettingsEnv } from "./settingsEnv";
import { AboutCard } from "./rows/AboutCard";
import { LanguageRow, LaunchAtLoginRow } from "./rows/GeneralRows";
import { DiagnosticsRow, DiscussionsRow, GuidesRow, LogFolderRow, ReportIssueRow, ShortcutsRow } from "./rows/HelpRows";
import { NerdStatsRow } from "./rows/NerdStatsRow";
import type { PreferenceChoiceDef } from "./rows/PreferenceChoice";
import type { PreferenceSwitchDef } from "./rows/PreferenceSwitch";
import { BetaChannelRow, UpdateCheckRow } from "./rows/UpdateRows";

/**
 * A setting is a row here and a place on a page below. A stored preference with an on/off value
 * needs no component of its own (`switch`), nor does one with a few named values (`choice`); anything
 * with its own reading, writing or result is a component that receives the whole `SettingsEnv`
 * (`custom`).
 */
export type SettingRowDef = {
  /** Where it does something; without it, everywhere. */
  platforms?: readonly OsName[];
} & (
  | ({ kind: "switch" } & { [K in PreferenceKey]: PreferenceSwitchDef<K> }[PreferenceKey])
  | ({ kind: "choice" } & { [K in PreferenceKey]: PreferenceChoiceDef<K> }[PreferenceKey])
  | { kind: "custom"; Row: ComponentType<SettingsEnv> }
);

export const SETTING_ROWS = {
  launchAtLogin: { kind: "custom", Row: LaunchAtLoginRow },
  language: { kind: "custom", Row: LanguageRow },
  launchLights: {
    kind: "choice",
    pref: "launchLights",
    options: [
      { value: "resume", labelKey: "settings:launchLights.resume" },
      { value: "off", labelKey: "settings:launchLights.off" },
    ],
    labelKey: "settings:launchLights.label",
    testId: "launch-lights",
  },
  awayLights: {
    kind: "switch",
    platforms: ["macOS", "Windows"],
    pref: "awayLights",
    on: "off",
    off: "keep",
    labelKey: "settings:awayLights.label",
    hintKey: "settings:awayLights.hint",
    testId: "away-lights-toggle",
  },
  closeAction: {
    kind: "choice",
    pref: "closeAction",
    options: [
      { value: "tray", labelKey: "settings:closeAction.tray" },
      { value: "quit", labelKey: "settings:closeAction.quit" },
    ],
    labelKey: "settings:closeAction.label",
    hintKey: "settings:closeAction.hint",
    testId: "close-action",
  },
  notifications: {
    kind: "switch",
    pref: "notifications",
    on: "on",
    off: "off",
    labelKey: "settings:notifications.label",
    hintKey: "settings:notifications.hint",
    testId: "notifications-toggle",
  },
  stripOffNotice: {
    kind: "switch",
    pref: "hideStripOffNotice",
    on: false,
    off: true,
    labelKey: "settings:stripOffNotice.label",
    hintKey: "settings:stripOffNotice.hint",
    testId: "strip-off-notice-toggle",
  },
  uiZoom: {
    kind: "choice",
    pref: "uiZoom",
    options: [
      { value: 90, labelKey: "settings:uiZoom.p90" },
      { value: 100, labelKey: "settings:uiZoom.p100" },
      { value: 110, labelKey: "settings:uiZoom.p110" },
      { value: 125, labelKey: "settings:uiZoom.p125" },
    ],
    labelKey: "settings:uiZoom.label",
    testId: "ui-zoom",
  },
  reduceMotion: {
    kind: "switch",
    pref: "motion",
    on: "reduce",
    off: "system",
    labelKey: "settings:motion.label",
    hintKey: "settings:motion.hint",
    testId: "reduce-motion-toggle",
  },
  nerdStats: { kind: "custom", Row: NerdStatsRow },
  updateCheck: { kind: "custom", Row: UpdateCheckRow },
  betaChannel: { kind: "custom", Row: BetaChannelRow },
  guides: { kind: "custom", Row: GuidesRow },
  logFolder: { kind: "custom", Row: LogFolderRow },
  reportIssue: { kind: "custom", Row: ReportIssueRow },
  discussions: { kind: "custom", Row: DiscussionsRow },
  shortcuts: { kind: "custom", Row: ShortcutsRow },
  diagnostics: { kind: "custom", Row: DiagnosticsRow },
  about: { kind: "custom", Row: AboutCard },
  apps: { kind: "custom", Row: AppLights },
  schedule: { kind: "custom", Row: Schedule },
} satisfies Record<string, SettingRowDef>;

export type SettingRowId = keyof typeof SETTING_ROWS;

export type SettingsPageId = "general" | "apps" | "schedule" | "appearance" | "updates" | "help" | "about";

interface SettingsPageDef {
  labelKey: TranslationKey;
  /** What the page is about, behind an ⓘ beside its name. */
  hintKey?: TranslationKey;
  rows: readonly SettingRowId[];
}

/** The rail in order: a new page fails to compile until it has a row here. */
export const SETTINGS_PAGES = {
  general: { labelKey: "settings:pages.general", rows: ["language", "launchAtLogin", "launchLights", "awayLights", "closeAction", "notifications", "stripOffNotice"] },
  apps: { labelKey: "settings:pages.apps", hintKey: "settings:apps.hint", rows: ["apps"] },
  schedule: { labelKey: "settings:pages.schedule", hintKey: "settings:schedule.hint", rows: ["schedule"] },
  appearance: { labelKey: "settings:pages.appearance", rows: ["uiZoom", "reduceMotion", "nerdStats"] },
  updates: { labelKey: "settings:pages.updates", rows: ["updateCheck", "betaChannel"] },
  help: { labelKey: "settings:pages.help", rows: ["guides", "shortcuts", "logFolder", "diagnostics", "reportIssue", "discussions"] },
  about: { labelKey: "settings:pages.about", rows: ["about"] },
} satisfies Record<SettingsPageId, SettingsPageDef>;

export const SETTINGS_PAGE_IDS = Object.keys(SETTINGS_PAGES) as SettingsPageId[];

/** The rows a page has on this system. One that cannot be told is given them all. */
export function settingsPage(id: SettingsPageId): SettingsPageDef {
  const os = detectOsName();
  const page: SettingsPageDef = SETTINGS_PAGES[id];
  const isHere = ({ platforms }: SettingRowDef) => os === null || platforms === undefined || platforms.includes(os);
  return { ...page, rows: page.rows.filter((row) => isHere(settingRow(row))) };
}

export function settingRow(id: SettingRowId): SettingRowDef {
  return SETTING_ROWS[id];
}
