import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const i18n = vi.hoisted(() => ({ language: "en" }));
const changeLanguage = vi.hoisted(() => vi.fn<(lang: string) => Promise<void>>());
const save = vi.hoisted(() => vi.fn<(partial: Record<string, unknown>) => Promise<void>>());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n }),
}));
vi.mock("@/features/i18n/i18n", () => ({
  changeLanguage,
  I18N_DEFAULT_LANGUAGE: "en",
  I18N_SUPPORTED_LANGUAGES: ["de", "en", "fr", "tr"],
  I18N_LANGUAGE_NAMES: { de: "Deutsch", en: "English", fr: "Français", tr: "Türkçe" },
}));
vi.mock("@/features/persistence/shellStore", () => ({ shellStore: { save } }));
vi.mock("@/features/tray/trayController", () => ({
  getStartupEnabled: vi.fn<() => Promise<boolean>>(),
  setStartup: vi.fn<(enabled: boolean) => Promise<void>>(),
}));

import { LanguageRow } from "../GeneralRows";

beforeEach(() => {
  i18n.language = "en";
  changeLanguage.mockReset().mockResolvedValue(undefined);
  save.mockReset().mockResolvedValue(undefined);
});

const open = () => fireEvent.click(screen.getByTestId("language-list"));

describe("LanguageRow", () => {
  it("lists every language in its own words, the one in use chosen", () => {
    i18n.language = "fr";
    render(<LanguageRow />);
    expect(screen.getByTestId("language-list")).toHaveTextContent("Français");
    open();
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Deutsch", "English", "Français", "Türkçe"]);
    expect(screen.getByRole("option", { name: "Français" })).toHaveAttribute("aria-selected", "true");
  });

  it("asks for nothing when the language in use is picked", async () => {
    render(<LanguageRow />);
    open();
    fireEvent.click(screen.getByRole("option", { name: "English" }));
    // The list closes as the pick is handed on.
    await waitFor(() => expect(screen.getByTestId("language-list")).toHaveAttribute("aria-expanded", "false"));
    expect(changeLanguage).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("switches and saves the choice", async () => {
    render(<LanguageRow />);
    open();
    fireEvent.click(screen.getByRole("option", { name: "Deutsch" }));
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({ language: "de" }));
    expect(changeLanguage).toHaveBeenCalledExactlyOnceWith("de");
  });
});
