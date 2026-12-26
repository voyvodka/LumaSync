/**
 * default-language.test.ts
 *
 * A first launch follows the system when it speaks one of our languages; after that only the user moves it.
 *
 * Tests mock the shell store so they need no Tauri runtime.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// Mock the persistence layer so tests don't require a running Tauri runtime
// ---------------------------------------------------------------------------

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: vi.fn(),
    save: vi.fn(),
    reset: vi.fn(),
    isFirstLaunch: vi.fn<() => Promise<boolean>>(),
  },
}));

import { shellStore } from "@/features/persistence/shellStore";
import { DEFAULT_SHELL_STATE, SHELL_STATE_SCHEMA_VERSION } from "@/shared/contracts/shell";
import { resolveInitialLanguage } from "../languagePolicy";

describe("resolveInitialLanguage()", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(shellStore.isFirstLaunch).mockResolvedValue(false);
    vi.mocked(shellStore.save).mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const system = (tag: string) => vi.spyOn(window.navigator, "language", "get").mockReturnValue(tag);

  it.each([
    ["tr-TR", "tr"],
    ["tr", "tr"],
    ["en-GB", "en"],
    ["de-AT", "de"],
    ["fr-CA", "fr"],
  ])("starts a first launch on a %s system in %s, and keeps it", async (tag, expected) => {
    system(tag);
    vi.mocked(shellStore.load).mockResolvedValue({ ...DEFAULT_SHELL_STATE });
    vi.mocked(shellStore.isFirstLaunch).mockResolvedValue(true);

    expect(await resolveInitialLanguage()).toBe(expected);
    // Kept: the next launch is not a first one, and would fall back to English.
    expect(shellStore.save).toHaveBeenCalledExactlyOnceWith({
      schemaVersion: SHELL_STATE_SCHEMA_VERSION,
      language: expected,
    });
  });

  // A saved "en" says English was the system's or the user's: a language added later is offered only without it.
  it.each(["es-ES", "nl", ""])("starts a first launch on a system in no language of ours (%j) in English, and names none", async (tag) => {
    system(tag);
    vi.mocked(shellStore.load).mockResolvedValue({ ...DEFAULT_SHELL_STATE });
    vi.mocked(shellStore.isFirstLaunch).mockResolvedValue(true);

    expect(await resolveInitialLanguage()).toBe("en");
    // The version still: a file without one is read as from before versions were kept.
    expect(shellStore.save).toHaveBeenCalledExactlyOnceWith({ schemaVersion: SHELL_STATE_SCHEMA_VERSION });
  });

  it("leaves an install that never named a language in the English it has been in", async () => {
    system("tr-TR");
    vi.mocked(shellStore.load).mockResolvedValue({ ...DEFAULT_SHELL_STATE, trayHintShown: true });

    expect(await resolveInitialLanguage()).toBe("en");
    expect(shellStore.save).not.toHaveBeenCalled();
  });

  it("never moves a language already chosen", async () => {
    system("tr-TR");
    vi.mocked(shellStore.load).mockResolvedValue({ ...DEFAULT_SHELL_STATE, language: "en" });

    expect(await resolveInitialLanguage()).toBe("en");
    expect(shellStore.save).not.toHaveBeenCalled();
  });

  it("shows the system's language even when it cannot be saved", async () => {
    system("tr-TR");
    vi.mocked(shellStore.load).mockResolvedValue({ ...DEFAULT_SHELL_STATE });
    vi.mocked(shellStore.isFirstLaunch).mockResolvedValue(true);
    vi.mocked(shellStore.save).mockRejectedValue(new Error("disk full"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await resolveInitialLanguage()).toBe("tr");
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
  });

  it("Test 2: persisted language — returns stored language code when one exists", async () => {
    // Arrange: simulate returning user with 'tr' saved
    vi.mocked(shellStore.load).mockResolvedValue({
      schemaVersion: 1,
      windowCenterX: null,
      windowCenterY: null,
      lastSection: "lights",
      trayHintShown: false,
      language: "tr",
    });

    // Act
    const result = await resolveInitialLanguage();

    // Assert
    expect(result).toBe("tr");
  });

  it("Test 3: unknown locale falls back to 'en'", async () => {
    // Arrange: simulate corrupt or unsupported locale in store
    vi.mocked(shellStore.load).mockResolvedValue({
      schemaVersion: 1,
      windowCenterX: null,
      windowCenterY: null,
      lastSection: "lights",
      trayHintShown: false,
      language: "xx-UNKNOWN",
    });

    // Act
    const result = await resolveInitialLanguage();

    // Assert — unknown locale not in supported list, policy falls back to 'en'
    expect(result).toBe("en");
  });

  it("Test 4: storage load failure falls back to 'en'", async () => {
    // Arrange: simulate persistence layer load error
    vi.mocked(shellStore.load).mockRejectedValue(new Error("store unavailable"));

    // Act
    const result = await resolveInitialLanguage();

    // Assert
    expect(result).toBe("en");
  });
});
