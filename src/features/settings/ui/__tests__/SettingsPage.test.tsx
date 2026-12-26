import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as issueReport from "@/shared/lib/issueReport";
import type { OsName } from "@/shared/lib/issueReport";

const { getStartupEnabledMock, setStartupMock, loadShellStoreMock, openLogDirMock } = vi.hoisted(() => ({
  getStartupEnabledMock: vi.fn<() => Promise<boolean>>(),
  setStartupMock: vi.fn<(enabled: boolean) => Promise<boolean>>(),
  loadShellStoreMock: vi.fn<() => Promise<Record<string, unknown>>>(),
  openLogDirMock: vi.fn<() => Promise<void>>(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en" },
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && "time" in opts ? `${key}[time=${String(opts.time)}]` : key,
  }),
}));

vi.mock("@/features/tray/trayController", () => ({
  getStartupEnabled: () => getStartupEnabledMock(),
  setStartup: (enabled: boolean) => setStartupMock(enabled),
}));

vi.mock("@/features/i18n/i18n", () => ({
  I18N_SUPPORTED_LANGUAGES: ["en", "tr"],
  I18N_LANGUAGE_NAMES: { en: "English", tr: "Türkçe" },
  changeLanguage: vi.fn<(lang: string) => Promise<void>>(),
}));

const { saveShellStoreMock } = vi.hoisted(() => ({
  saveShellStoreMock: vi.fn<(partial: unknown) => Promise<void>>(),
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    save: (partial: unknown) => saveShellStoreMock(partial),
    load: () => loadShellStoreMock(),
    onSaved: () => () => {},
  },
}));

vi.mock("@/features/platform/platformApi", () => ({
  openLogDir: () => openLogDirMock(),
}));

const os = vi.hoisted(() => ({ name: "Windows" as OsName | null }));
vi.mock("@/shared/lib/issueReport", async (importActual) => ({ ...(await importActual<typeof issueReport>()), detectOsName: () => os.name }));

import { __resetPreferencesForTests } from "@/features/persistence/preferences";

import { __resetLaunchAtLoginForTests } from "../rows/GeneralRows";
import { SettingsPage } from "../SettingsPage";
import type { SettingsPageId } from "../settingsRegistry";

type Env = Parameters<typeof SettingsPage>[0];
const BASE: Env = { onCheckForUpdates: () => {}, isCheckingForUpdates: false, localOutputConnected: false };

async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

async function renderPage(page: SettingsPageId, props: Partial<Env> = {}) {
  const view = render(<SettingsPage {...BASE} {...props} />);
  await act(async () => {
    screen.getByTestId(`settings-page-${page}`).click();
  });
  await settle();
  return view;
}

describe("SettingsPage", () => {
  beforeEach(() => {
    getStartupEnabledMock.mockReset().mockResolvedValue(false);
    setStartupMock.mockReset().mockImplementation((enabled) => Promise.resolve(enabled));
    loadShellStoreMock.mockReset().mockResolvedValue({});
    saveShellStoreMock.mockReset().mockResolvedValue(undefined);
    openLogDirMock.mockReset().mockResolvedValue(undefined);
    __resetPreferencesForTests();
    __resetLaunchAtLoginForTests();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("launch at login", () => {
    // The old toggle read the OS state and inverted it, so a stale switch
    // turned autostart off when the user asked for on.
    it("asks for exactly the value the switch moved to", async () => {
      getStartupEnabledMock.mockResolvedValue(false);
      await renderPage("general");

      const toggle = screen.getByTestId("launch-at-login-toggle");
      await act(async () => {
        toggle.click();
      });

      expect(setStartupMock).toHaveBeenCalledWith(true);
      expect(toggle).toHaveAttribute("aria-checked", "true");
    });

    it("logs a failed change and says so on the row", async () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      setStartupMock.mockRejectedValue(new Error("launchd refused"));
      await renderPage("general");

      await act(async () => {
        screen.getByTestId("launch-at-login-toggle").click();
      });

      expect(screen.getByTestId("startup-error")).toHaveTextContent("settings:startupTray.writeError");
      expect(screen.getByTestId("startup-error")).toHaveAttribute("role", "alert");
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining("[LumaSync]"), expect.any(Error));
    });
  });
});
