/** useAutoUpdater state machine, mocked at `../updaterApi`, `listen` and the
 * shell store. The commands never reject — a rejection is the invoke layer
 * failing, which is a separate path from a coded failure, and both are covered. */
import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { UPDATER_STATUS, type UpdateDownloadProgress, type UpdateMetadata } from "@/shared/contracts/updater";

// ---------------------------------------------------------------------------
// Module mocks — vi.mock paths are resolved relative to the TEST file location
// ---------------------------------------------------------------------------

vi.mock("../updaterApi", () => ({
  checkForUpdate: vi.fn<typeof updaterApiModule.checkForUpdate>(),
  downloadAndInstallUpdate: vi.fn<typeof updaterApiModule.downloadAndInstallUpdate>(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(),
}));

const savedListeners = vi.hoisted(() => new Set<(saved: Record<string, unknown>) => void>());
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: vi.fn().mockResolvedValue({ updateChannel: "stable" }),
    onSaved: (listener: (saved: Record<string, unknown>) => void) => {
      savedListeners.add(listener);
      return () => savedListeners.delete(listener);
    },
  },
}));

vi.mock("@/features/shell/launchApi", () => ({
  readE2eBuild: vi.fn<typeof launchApiModule.readE2eBuild>().mockResolvedValue(false),
}));

// ---------------------------------------------------------------------------
// Imports (after mock declarations)
// ---------------------------------------------------------------------------
import { listen } from "@tauri-apps/api/event";
import { shellStore } from "@/features/persistence/shellStore";
import { readE2eBuild } from "@/features/shell/launchApi";
import { checkForUpdate, downloadAndInstallUpdate } from "../updaterApi";
import { UPDATE_CHECK_INTERVAL_MS, UPDATE_CHECK_RETRY_DELAYS_MS } from "../updateCheckSchedule";
import { useAutoUpdater } from "../useAutoUpdater";
import { useBackgroundUpdateChecks } from "../useBackgroundUpdateChecks";
import { isUpdateModalStatus } from "../updateModalStatus";
import { UPDATE_CHECK_FAILED_NOTICE_MS } from "../useUpdateCheckFailedNotice";
import type * as updaterApiModule from "../updaterApi";
import type * as launchApiModule from "@/features/shell/launchApi";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const UPDATE: UpdateMetadata = {
  version: "1.2.3",
  currentVersion: "1.0.0",
  date: "2026-05-04",
  body: "test release",
};

function status(code: string, message = "") {
  return { code, message, details: null } as never;
}

type CheckResponse = Awaited<ReturnType<typeof checkForUpdate>>;

const offers = (update: UpdateMetadata, channel: "stable" | "beta" = "stable"): CheckResponse => ({
  status: status(UPDATER_STATUS.UPDATE_AVAILABLE),
  channel,
  update,
});
const upToDate = (channel: "stable" | "beta" = "stable"): CheckResponse => ({
  status: status(UPDATER_STATUS.UP_TO_DATE),
  channel,
  update: null,
});
const checkFails = (): CheckResponse => ({
  status: status(UPDATER_STATUS.CHECK_FAILED, "offline"),
  channel: "stable",
  update: null,
});

/** The next check stays in flight until the test answers it. */
function holdNextCheck(): (response: CheckResponse) => Promise<void> {
  let answer: (response: CheckResponse) => void = () => {};
  vi.mocked(checkForUpdate).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  return (response) =>
    act(async () => {
      answer(response);
      await Promise.resolve();
    });
}

/** The updater with the schedule that runs its background checks, as the shell has them; its launch check brings `first`. */
async function renderScheduled(first: CheckResponse) {
  vi.mocked(checkForUpdate).mockResolvedValueOnce(first);
  const hook = renderHook(() => {
    const updater = useAutoUpdater();
    useBackgroundUpdateChecks(updater.checkForUpdatesInBackground);
    return updater;
  });
  await act(async () => {});
  return hook;
}

/** Capture the progress handler so a test can drive it like Rust would. */
function captureProgressHandler() {
  let handler: ((event: { payload: UpdateDownloadProgress }) => void) | undefined;
  vi.mocked(listen).mockImplementation(((_event: string, cb: never) => {
    handler = cb as unknown as typeof handler;
    return Promise.resolve(() => {});
  }) as never);
  return () => handler;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("useAutoUpdater", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // An answer queued and never asked for must not reach the next case.
    vi.mocked(checkForUpdate).mockReset();
    vi.mocked(shellStore.load).mockResolvedValue(
      { updateChannel: "stable" } as Awaited<ReturnType<typeof shellStore.load>>,
    );
    vi.mocked(listen).mockResolvedValue((() => {}) as never);
    vi.mocked(downloadAndInstallUpdate).mockResolvedValue({
      status: status(UPDATER_STATUS.INSTALL_STARTED),
    });
    vi.mocked(readE2eBuild).mockResolvedValue(false);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("transitions idle → available when an update exists", async () => {
    vi.mocked(checkForUpdate).mockResolvedValue({
      status: status(UPDATER_STATUS.UPDATE_AVAILABLE),
      channel: "stable",
      update: UPDATE,
    });

    const { result } = renderHook(() => useAutoUpdater());
    expect(result.current.state.status).toBe("idle");

    await act(async () => {
      await result.current.checkForUpdates();
    });

    expect(result.current.state.status).toBe("available");
    if (result.current.state.status === "available") {
      expect(result.current.state.update).toEqual(UPDATE);
    }
  });

  it("transitions to error state when the invoke layer rejects", async () => {
    vi.mocked(checkForUpdate).mockRejectedValue(new Error("network timeout"));

    const { result } = renderHook(() => useAutoUpdater());

    await act(async () => {
      await result.current.checkForUpdates();
    });

    expect(result.current.state.status).toBe("error");
    if (result.current.state.status === "error") {
      expect(result.current.state.message).toBe("network timeout");
      // Uncoded, yet still a check failure: the wording must not say install.
      expect(result.current.state.phase).toBe("check");
      expect(result.current.state.code).toBeUndefined();
    }
  });

  /** A coded failure is not a rejection — it must still surface as an error. */
  it("surfaces UPDATER_CHECK_FAILED as an error without a rejection", async () => {
    vi.mocked(checkForUpdate).mockResolvedValue({
      status: status(UPDATER_STATUS.CHECK_FAILED, "Could not reach the update feed."),
      channel: "stable",
      update: null,
    });

    const { result } = renderHook(() => useAutoUpdater());

    await act(async () => {
      await result.current.checkForUpdates();
    });

    expect(result.current.state.status).toBe("error");
    if (result.current.state.status === "error") {
      expect(result.current.state.message).toBe("Could not reach the update feed.");
    }
  });

  it("stays idle when the feed reports UPDATER_UP_TO_DATE", async () => {
    vi.mocked(checkForUpdate).mockResolvedValue({
      status: status(UPDATER_STATUS.UP_TO_DATE),
      channel: "stable",
      update: null,
    });

    const { result } = renderHook(() => useAutoUpdater());

    await act(async () => {
      await result.current.checkForUpdates();
    });

    expect(result.current.state.status).toBe("idle");
  });

  // `idle` is also "never checked"; a manual check that found nothing said nothing.
  it("records when a check the user asked for came back up to date, and clears it on the next check", async () => {
    vi.mocked(checkForUpdate).mockResolvedValue({
      status: status(UPDATER_STATUS.UP_TO_DATE),
      channel: "stable",
      update: null,
    });
    const { result } = renderHook(() => useAutoUpdater());
    expect(result.current.upToDateAt).toBeNull();

    await act(async () => {
      await result.current.checkForUpdates();
    });
    expect(result.current.upToDateAt).toEqual(expect.any(Number));

    vi.mocked(checkForUpdate).mockResolvedValue({
      status: status(UPDATER_STATUS.UPDATE_AVAILABLE),
      channel: "stable",
      update: UPDATE,
    });
    await act(async () => {
      await result.current.checkForUpdates();
    });
    expect(result.current.upToDateAt).toBeNull();
  });

  it("says nothing about being up to date after the startup check nobody asked for", async () => {
    vi.mocked(checkForUpdate).mockResolvedValue({
      status: status(UPDATER_STATUS.UP_TO_DATE),
      channel: "stable",
      update: null,
    });
    const { result } = renderHook(() => useAutoUpdater());

    await act(async () => {
      await result.current.checkForUpdatesInBackground();
    });
    expect(result.current.upToDateAt).toBeNull();
  });

  it("records when any check got an answer, the startup one included, but not a failed one", async () => {
    vi.mocked(checkForUpdate).mockResolvedValue({
      status: status(UPDATER_STATUS.UP_TO_DATE),
      channel: "stable",
      update: null,
    });
    const { result } = renderHook(() => useAutoUpdater());
    expect(result.current.checkedAt).toBeNull();

    await act(async () => {
      await result.current.checkForUpdatesInBackground();
    });
    const first = result.current.checkedAt;
    expect(first).toEqual(expect.any(Number));

    vi.mocked(checkForUpdate).mockResolvedValue({
      status: status(UPDATER_STATUS.CHECK_FAILED, "offline"),
      channel: "stable",
      update: null,
    });
    await act(async () => {
      await result.current.checkForUpdatesInBackground();
    });
    expect(result.current.checkedAt).toBe(first);
  });

  it("transitions to error when the install command rejects", async () => {
    vi.mocked(downloadAndInstallUpdate).mockRejectedValue(new Error("disk full"));

    const { result } = renderHook(() => useAutoUpdater());

    await act(async () => {
      await result.current.downloadAndInstall(UPDATE);
    });

    expect(result.current.state.status).toBe("error");
    if (result.current.state.status === "error") {
      expect(result.current.state.message).toBe("disk full");
      expect(result.current.state.phase).toBe("install");
    }
  });

  it("transitions to error when the install returns UPDATER_INSTALL_FAILED", async () => {
    vi.mocked(downloadAndInstallUpdate).mockResolvedValue({
      status: status(UPDATER_STATUS.INSTALL_FAILED, "signature mismatch"),
    });

    const { result } = renderHook(() => useAutoUpdater());

    await act(async () => {
      await result.current.downloadAndInstall(UPDATE);
    });

    expect(result.current.state.status).toBe("error");
    if (result.current.state.status === "error") {
      expect(result.current.state.message).toBe("signature mismatch");
    }
  });

  it("reports download progress from the Rust event, then switches to installing", async () => {
    const getHandler = captureProgressHandler();
    let resolveInstall: (() => void) | undefined;
    vi.mocked(downloadAndInstallUpdate).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveInstall = () => resolve({ status: status(UPDATER_STATUS.INSTALL_STARTED) });
        }),
    );

    const { result } = renderHook(() => useAutoUpdater());

    let pending: Promise<void>;
    await act(async () => {
      pending = result.current.downloadAndInstall(UPDATE);
      await Promise.resolve();
    });

    await act(async () => {
      getHandler()?.({ payload: { downloadedBytes: 500, totalBytes: 1000, finished: false } });
    });

    expect(result.current.state.status).toBe("downloading");
    if (result.current.state.status === "downloading") {
      expect(result.current.state.progress).toBe(50);
      expect(result.current.state.totalBytes).toBe(1000);
    }

    await act(async () => {
      getHandler()?.({ payload: { downloadedBytes: 1000, totalBytes: 1000, finished: true } });
      resolveInstall?.();
      await pending;
    });

    expect(result.current.state.status).toBe("installing");
  });

  it("shows installing once the install succeeds, even without the finished event", async () => {
    const getHandler = captureProgressHandler();
    let resolveInstall: (() => void) | undefined;
    vi.mocked(downloadAndInstallUpdate).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveInstall = () => resolve({ status: status(UPDATER_STATUS.INSTALL_STARTED) });
        }),
    );

    const { result } = renderHook(() => useAutoUpdater());

    let pending: Promise<void>;
    await act(async () => {
      pending = result.current.downloadAndInstall(UPDATE);
      await Promise.resolve();
    });
    await act(async () => {
      getHandler()?.({ payload: { downloadedBytes: 900, totalBytes: 1000, finished: false } });
    });
    expect(result.current.state.status).toBe("downloading");

    await act(async () => {
      resolveInstall?.();
      await pending;
    });

    expect(result.current.state.status).toBe("installing");
  });

  it("channel reflects what Rust says it used, not just the store", async () => {
    vi.mocked(shellStore.load).mockResolvedValue(
      { updateChannel: "beta" } as Awaited<ReturnType<typeof shellStore.load>>,
    );
    // Disagreeing with the store on purpose, to tell the two reads apart.
    vi.mocked(checkForUpdate).mockResolvedValue({
      status: status(UPDATER_STATUS.UP_TO_DATE),
      channel: "stable",
      update: null,
    });

    const { result } = renderHook(() => useAutoUpdater());

    await act(async () => {
      await result.current.checkForUpdates();
    });

    expect(result.current.channel).toBe("stable");
  });

  it("dismiss() closes the modal without discarding what the updater is doing", async () => {
    vi.mocked(checkForUpdate).mockRejectedValue(new Error("oops"));

    const { result } = renderHook(() => useAutoUpdater());

    await act(async () => {
      await result.current.checkForUpdates();
    });
    expect(result.current.state.status).toBe("error");
    expect(result.current.isModalOpen).toBe(true);

    act(() => {
      result.current.dismiss();
    });

    expect(result.current.isModalOpen).toBe(false);
    // The state itself is untouched — collapsing it to `idle` is what let a
    // later progress event resurrect the modal from scratch.
    expect(result.current.state.status).toBe("error");
  });

  it("stringifies non-Error rejection values into the error message", async () => {
    vi.mocked(checkForUpdate).mockRejectedValue("string rejection");

    const { result } = renderHook(() => useAutoUpdater());

    await act(async () => {
      await result.current.checkForUpdates();
    });

    expect(result.current.state.status).toBe("error");
    if (result.current.state.status === "error") {
      expect(result.current.state.message).toBe("string rejection");
    }
  });
  describe("dismissal survives the events that used to reopen the modal", () => {
    async function startDownload() {
      const getHandler = captureProgressHandler();
      vi.mocked(downloadAndInstallUpdate).mockReturnValue(new Promise(() => {}) as never);
      const { result } = renderHook(() => useAutoUpdater());
      await act(async () => {
        void result.current.downloadAndInstall(UPDATE);
      });
      return { result, getHandler };
    }

    // Download and install are one backend call: a download put away used to
    // relaunch the app when it finished, with nothing on screen to say so.
    it("cannot put a download away, so it never relaunches the app unseen", async () => {
      const { result, getHandler } = await startDownload();

      act(() => {
        result.current.dismiss();
      });
      expect(result.current.isModalOpen).toBe(true);

      act(() => {
        getHandler()?.({ payload: { downloadedBytes: 2048, totalBytes: 2048, finished: true } });
      });
      expect(result.current.state.status).toBe("installing");
      expect(result.current.isModalOpen).toBe(true);
    });

    it("brings back an update put off with Later", async () => {
      vi.mocked(checkForUpdate).mockResolvedValue({
        status: status(UPDATER_STATUS.UPDATE_AVAILABLE),
        channel: "stable",
        update: UPDATE,
      });
      const { result } = renderHook(() => useAutoUpdater());
      await act(async () => {
        await result.current.checkForUpdates();
      });
      act(() => {
        result.current.dismiss();
      });
      expect(result.current.isModalOpen).toBe(false);

      act(() => {
        result.current.showUpdate();
      });
      expect(result.current.isModalOpen).toBe(true);
    });

    it("re-opens for a newer version after the previous one was put off", async () => {
      vi.mocked(checkForUpdate).mockResolvedValue({
        status: status(UPDATER_STATUS.UPDATE_AVAILABLE),
        channel: "stable",
        update: UPDATE,
      });
      const { result } = renderHook(() => useAutoUpdater());

      await act(async () => {
        await result.current.checkForUpdates();
      });
      act(() => {
        result.current.dismiss();
      });
      expect(result.current.isModalOpen).toBe(false);

      // Same status, different answer: suppressing it would hide the new
      // version behind the previous "Later".
      await act(async () => {
        await result.current.checkForUpdates();
      });

      expect(result.current.isModalOpen).toBe(true);
    });
  });

  // Closing the prompt on "Try again" and opening a new one with the answer was a flash.
  it("keeps the failed prompt up while Try again checks, then shows the answer in it", async () => {
    vi.mocked(checkForUpdate).mockRejectedValueOnce(new Error("offline"));
    const { result } = renderHook(() => useAutoUpdater());
    await act(async () => {
      await result.current.checkForUpdates();
    });
    expect(result.current.state.status).toBe("error");

    let resolveCheck: (value: Awaited<ReturnType<typeof checkForUpdate>>) => void = () => {};
    vi.mocked(checkForUpdate).mockReturnValueOnce(new Promise((resolve) => { resolveCheck = resolve; }));
    let pending: Promise<unknown> = Promise.resolve();
    await act(async () => {
      pending = result.current.checkForUpdates();
    });
    expect(result.current.state).toMatchObject({ status: "error", retrying: true });
    expect(result.current.isModalOpen).toBe(true);

    await act(async () => {
      resolveCheck({ status: status(UPDATER_STATUS.UPDATE_AVAILABLE), channel: "stable", update: UPDATE });
      await pending;
    });
    expect(result.current.state.status).toBe("available");
    expect(result.current.isModalOpen).toBe(true);
  });

  /** The startup check nobody asked for. It fails on every offline boot, so a
   *  failure is a notice, never the modal. */
  describe("background check", () => {
    const modalShown = (current: ReturnType<typeof useAutoUpdater>) =>
      current.isModalOpen && isUpdateModalStatus(current.state);

    async function runBackground() {
      const hook = renderHook(() => useAutoUpdater());
      await act(async () => {
        await hook.result.current.checkForUpdatesInBackground();
      });
      return hook;
    }

    it("does not open the modal when the invoke layer rejects, and raises the notice", async () => {
      vi.mocked(checkForUpdate).mockRejectedValue(new Error("check_for_update not allowed"));

      const { result } = await runBackground();

      expect(modalShown(result.current)).toBe(false);
      expect(result.current.state.status).toBe("idle");
      expect(result.current.checkFailedNotice).toEqual({ message: "check_for_update not allowed" });
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("[LumaSync] update check rejected (background)"),
        expect.any(Error),
      );
    });

    it("does not open the modal on a coded check failure, and logs it", async () => {
      vi.mocked(checkForUpdate).mockResolvedValue({
        status: status(UPDATER_STATUS.CHECK_FAILED, "offline"),
        channel: "stable",
        update: null,
      });

      const { result } = await runBackground();

      expect(modalShown(result.current)).toBe(false);
      expect(result.current.checkFailedNotice).toEqual({ code: UPDATER_STATUS.CHECK_FAILED, message: "offline" });
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining("[LumaSync] update check failed (background)"),
        { code: UPDATER_STATUS.CHECK_FAILED, message: "offline" },
      );
    });

    // Found on its own, an update is offered in the status bar, not put over the window.
    it("offers an update it finds without opening the prompt", async () => {
      vi.mocked(checkForUpdate).mockResolvedValue({
        status: status(UPDATER_STATUS.UPDATE_AVAILABLE),
        channel: "stable",
        update: UPDATE,
      });

      const { result } = await runBackground();

      expect(result.current.state.status).toBe("available");
      expect(modalShown(result.current)).toBe(false);
      expect(result.current.checkFailedNotice).toBeNull();
    });

    it("never reaches the feed in the e2e build, and turns the schedule off", async () => {
      vi.mocked(readE2eBuild).mockResolvedValue(true);
      const { result } = renderHook(() => useAutoUpdater());

      let outcome: unknown;
      await act(async () => {
        outcome = await result.current.checkForUpdatesInBackground();
      });

      expect(outcome).toBe("off");
      expect(checkForUpdate).not.toHaveBeenCalled();
      expect(result.current.state.status).toBe("idle");
      expect(result.current.checkFailedNotice).toBeNull();
    });

    it("tells the schedule whether the check failed", async () => {
      const { result } = renderHook(() => useAutoUpdater());
      const outcomes: unknown[] = [];

      vi.mocked(checkForUpdate).mockRejectedValueOnce(new Error("offline"));
      vi.mocked(checkForUpdate).mockResolvedValueOnce({
        status: status(UPDATER_STATUS.UP_TO_DATE),
        channel: "stable",
        update: null,
      });
      for (let i = 0; i < 2; i += 1) {
        await act(async () => {
          outcomes.push(await result.current.checkForUpdatesInBackground());
        });
      }

      expect(outcomes).toEqual(["failed", "done"]);
    });

    // A download under way is never restarted by the daily check.
    it("leaves a download under way alone", async () => {
      const { result } = renderHook(() => useAutoUpdater());
      act(() => {
        result.current.devSetState({
          status: "downloading",
          update: UPDATE,
          progress: 10,
          downloadedBytes: 1,
          totalBytes: 10,
          bytesPerSecond: 1,
          etaSeconds: 9,
        });
      });

      let outcome: unknown;
      await act(async () => {
        outcome = await result.current.checkForUpdatesInBackground();
      });

      expect(outcome).toBe("done");
      expect(checkForUpdate).not.toHaveBeenCalled();
    });

    // An update put off with Later is checked again, so a newer one replaces it — quietly, and
    // without the offer blinking out while the check runs or when it fails.
    it("re-checks an update put off with Later, keeps it offered, and never reopens the prompt", async () => {
      vi.mocked(checkForUpdate).mockResolvedValue({
        status: status(UPDATER_STATUS.UPDATE_AVAILABLE),
        channel: "stable",
        update: UPDATE,
      });
      const { result } = renderHook(() => useAutoUpdater());
      await act(async () => {
        await result.current.checkForUpdates();
      });
      act(() => {
        result.current.dismiss();
      });

      const newer = { ...UPDATE, version: `${UPDATE.version}1` };
      let resolveCheck: (value: Awaited<ReturnType<typeof checkForUpdate>>) => void = () => {};
      vi.mocked(checkForUpdate).mockReturnValueOnce(new Promise((resolve) => { resolveCheck = resolve; }));
      let pending: Promise<unknown> = Promise.resolve();
      await act(async () => {
        pending = result.current.checkForUpdatesInBackground();
      });
      expect(result.current.state.status).toBe("available");

      await act(async () => {
        resolveCheck({ status: status(UPDATER_STATUS.UPDATE_AVAILABLE), channel: "stable", update: newer });
        await pending;
      });
      expect(result.current.state.status === "available" && result.current.state.update.version).toBe(newer.version);
      expect(result.current.isModalOpen).toBe(false);

      vi.mocked(checkForUpdate).mockRejectedValueOnce(new Error("offline"));
      await act(async () => {
        await result.current.checkForUpdatesInBackground();
      });
      expect(result.current.state.status).toBe("available");
      expect(result.current.isModalOpen).toBe(false);
    });

    it("does not replace an error the prompt still shows", async () => {
      vi.mocked(checkForUpdate).mockRejectedValue(new Error("offline"));
      const { result } = renderHook(() => useAutoUpdater());
      await act(async () => {
        await result.current.checkForUpdates();
      });
      vi.mocked(checkForUpdate).mockClear();

      await act(async () => {
        await result.current.checkForUpdatesInBackground();
      });

      expect(checkForUpdate).not.toHaveBeenCalled();
      expect(result.current.state).toMatchObject({ status: "error", phase: "check" });
    });

    it("a user check still opens the modal on the same failure", async () => {
      vi.mocked(checkForUpdate).mockRejectedValue(new Error("check_for_update not allowed"));
      const { result } = await runBackground();
      expect(result.current.checkFailedNotice).not.toBeNull();

      await act(async () => {
        await result.current.checkForUpdates();
      });

      expect(modalShown(result.current)).toBe(true);
      expect(result.current.state).toMatchObject({ status: "error", phase: "check" });
      // The modal now says it; the notice would only repeat it.
      expect(result.current.checkFailedNotice).toBeNull();
    });

    it("keeps the notice through a retry and clears it once the retry succeeds", async () => {
      vi.mocked(checkForUpdate).mockRejectedValueOnce(new Error("offline"));
      const { result } = await runBackground();
      const failure = result.current.checkFailedNotice;
      expect(failure).not.toBeNull();

      let resolveCheck: ((value: Awaited<ReturnType<typeof checkForUpdate>>) => void) | undefined;
      vi.mocked(checkForUpdate).mockImplementationOnce(
        () => new Promise((resolve) => (resolveCheck = resolve)),
      );
      let pending: Promise<void>;
      await act(async () => {
        pending = result.current.checkForUpdates();
        await Promise.resolve();
      });
      expect(result.current.state.status).toBe("checking");
      expect(result.current.checkFailedNotice).toBe(failure);

      await act(async () => {
        resolveCheck?.({ status: status(UPDATER_STATUS.UP_TO_DATE), channel: "stable", update: null });
        await pending;
      });
      expect(result.current.checkFailedNotice).toBeNull();
      expect(modalShown(result.current)).toBe(false);
    });

    it("does not let the notice expire under a retry that is still running", async () => {
      vi.useFakeTimers();
      try {
        vi.mocked(checkForUpdate).mockRejectedValueOnce(new Error("offline"));
        const { result } = await runBackground();
        expect(result.current.checkFailedNotice).not.toBeNull();

        // A slow feed: the retry outlives the notice's own countdown.
        vi.mocked(checkForUpdate).mockReturnValueOnce(new Promise(() => {}));
        await act(async () => {
          void result.current.checkForUpdates();
          await Promise.resolve();
        });
        await act(async () => {
          vi.advanceTimersByTime(UPDATE_CHECK_FAILED_NOTICE_MS * 2);
        });

        expect(result.current.state.status).toBe("checking");
        expect(result.current.checkFailedNotice).not.toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("lets the notice go on its own timer, counted only while the window is visible", async () => {
      vi.useFakeTimers();
      const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      try {
        vi.mocked(checkForUpdate).mockRejectedValue(new Error("offline"));
        const { result } = await runBackground();

        // Started in the tray: nobody has seen it yet.
        await act(async () => {
          vi.advanceTimersByTime(UPDATE_CHECK_FAILED_NOTICE_MS * 2);
        });
        expect(result.current.checkFailedNotice).not.toBeNull();

        visibility.mockReturnValue("visible");
        await act(async () => {
          document.dispatchEvent(new Event("visibilitychange"));
          vi.advanceTimersByTime(UPDATE_CHECK_FAILED_NOTICE_MS - 1);
        });
        expect(result.current.checkFailedNotice).not.toBeNull();

        await act(async () => {
          vi.advanceTimersByTime(1);
        });
        expect(result.current.checkFailedNotice).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("a check that answers after the user moved on", () => {
    const shown = (current: ReturnType<typeof useAutoUpdater>) => current.isModalOpen && isUpdateModalStatus(current.state);

    /** Every render's prompt: a state that shows for one frame is a flash. */
    async function withOfferPutOff() {
      const frames: boolean[] = [];
      const hook = renderHook(() => {
        const updater = useAutoUpdater();
        frames.push(shown(updater));
        return updater;
      });
      vi.mocked(checkForUpdate).mockResolvedValueOnce(offers(UPDATE));
      await act(async () => {
        await hook.result.current.checkForUpdatesInBackground();
      });
      expect(hook.result.current.state.status).toBe("available");
      frames.length = 0;
      return { ...hook, frames };
    }

    it("never opens the prompt on Check now before the answer", async () => {
      const { result, frames } = await withOfferPutOff();
      const answer = holdNextCheck();
      let channelRead: () => void = () => {};
      vi.mocked(shellStore.load).mockReturnValueOnce(
        new Promise((resolve) => {
          channelRead = () => resolve({ updateChannel: "stable" } as Awaited<ReturnType<typeof shellStore.load>>);
        }),
      );

      act(() => {
        void result.current.checkForUpdates();
      });
      await act(async () => channelRead());
      expect(result.current.state.status).toBe("checking");
      expect(frames).not.toContain(true);

      await answer(offers(UPDATE));
      expect(shown(result.current)).toBe(true);
    });

    it("goes back to the offered update once a failed Check now is closed", async () => {
      const { result } = await withOfferPutOff();
      vi.mocked(checkForUpdate).mockResolvedValue(checkFails());
      await act(async () => {
        await result.current.checkForUpdates();
      });
      expect(result.current.state).toMatchObject({ status: "error", phase: "check" });
      expect(shown(result.current)).toBe(true);
      // Through a retry that fails as well.
      await act(async () => {
        await result.current.checkForUpdates();
      });

      act(() => result.current.dismiss());

      expect(result.current.state).toMatchObject({ status: "available", update: UPDATE });
      expect(shown(result.current)).toBe(false);
    });

    it("stays away when the prompt is closed while Try again still checks, and that fails", async () => {
      const { result } = await withOfferPutOff();
      vi.mocked(checkForUpdate).mockResolvedValueOnce(checkFails());
      await act(async () => {
        await result.current.checkForUpdates();
      });
      const answer = holdNextCheck();
      await act(async () => {
        void result.current.checkForUpdates();
      });
      act(() => result.current.dismiss());

      await answer(checkFails());

      expect(result.current.state.status).toBe("available");
      expect(shown(result.current)).toBe(false);
    });

    it.each([
      ["the same update", () => offers(UPDATE)],
      ["a failure", checkFails],
    ])("leaves a prompt opened meanwhile up when a background check brings %s", async (_name, response) => {
      const { result } = await withOfferPutOff();
      const answer = holdNextCheck();
      await act(async () => {
        void result.current.checkForUpdatesInBackground();
      });
      act(() => result.current.showUpdate());
      expect(shown(result.current)).toBe(true);

      await answer(response());

      expect(result.current.state.status).toBe("available");
      expect(shown(result.current)).toBe(true);
    });

    // Download and install are one backend call: hidden by the answer, it relaunched the app unannounced.
    it.each([
      ["the same update", () => offers(UPDATE)],
      ["nothing newer", () => upToDate()],
      ["a failure", checkFails],
    ])("never touches an install under way when a background check brings %s", async (_name, response) => {
      const { result } = await withOfferPutOff();
      const answer = holdNextCheck();
      await act(async () => {
        void result.current.checkForUpdatesInBackground();
      });
      vi.mocked(downloadAndInstallUpdate).mockReturnValue(new Promise(() => {}));
      act(() => result.current.showUpdate());
      await act(async () => {
        void result.current.downloadAndInstall(UPDATE);
      });

      await answer(response());

      expect(result.current.state.status).toBe("downloading");
      expect(shown(result.current)).toBe(true);
      expect(result.current.checkFailedNotice).toBeNull();
    });
  });

  // Rust hands the update it found to one install attempt, so the offer cannot simply be put back:
  // it left the status bar until the next daily check.
  describe("closing an install that failed", () => {
    const shown = (current: ReturnType<typeof useAutoUpdater>) => current.isModalOpen && isUpdateModalStatus(current.state);

    async function withFailedInstall() {
      const hook = await renderScheduled(offers(UPDATE));
      vi.mocked(downloadAndInstallUpdate).mockResolvedValue({ status: status(UPDATER_STATUS.INSTALL_FAILED, "dropped") });
      await act(async () => {
        await hook.result.current.downloadAndInstall(UPDATE);
      });
      expect(shown(hook.result.current)).toBe(true);
      vi.mocked(checkForUpdate).mockClear();
      return hook;
    }

    it("looks the update up again and offers it, without the prompt", async () => {
      const { result } = await withFailedInstall();
      vi.mocked(checkForUpdate).mockResolvedValueOnce(offers(UPDATE));

      await act(async () => result.current.dismiss());

      expect(checkForUpdate).toHaveBeenCalledTimes(1);
      expect(result.current.state).toMatchObject({ status: "available", update: UPDATE });
      expect(shown(result.current)).toBe(false);
    });

    it("does so after a Try again that failed as well", async () => {
      const { result } = await withFailedInstall();
      vi.mocked(checkForUpdate).mockResolvedValueOnce(checkFails()).mockResolvedValueOnce(offers(UPDATE));
      await act(async () => {
        await result.current.checkForUpdates();
      });

      await act(async () => result.current.dismiss());

      expect(result.current.state).toMatchObject({ status: "available", update: UPDATE });
      expect(shown(result.current)).toBe(false);
    });

    it("tries again within minutes while the network is still away", async () => {
      vi.useFakeTimers();
      try {
        const { result } = await withFailedInstall();
        vi.mocked(checkForUpdate).mockResolvedValueOnce(checkFails()).mockResolvedValueOnce(offers(UPDATE));

        await act(async () => result.current.dismiss());
        expect(shown(result.current)).toBe(false);
        await act(() => vi.advanceTimersByTimeAsync(UPDATE_CHECK_RETRY_DELAYS_MS[0]!));

        expect(result.current.state).toMatchObject({ status: "available", update: UPDATE });
      } finally {
        vi.useRealTimers();
      }
    });

    it("asks nothing when what failed was only a check", async () => {
      const { result } = await renderScheduled(upToDate());
      vi.mocked(checkForUpdate).mockResolvedValueOnce(checkFails());
      await act(async () => {
        await result.current.checkForUpdates();
      });
      vi.mocked(checkForUpdate).mockClear();

      await act(async () => result.current.dismiss());

      expect(checkForUpdate).not.toHaveBeenCalled();
      expect(shown(result.current)).toBe(false);
    });
  });

  // Install kept offering, and installing, a prerelease after its user had left the beta.
  describe("a change of channel", () => {
    const BETA = { ...UPDATE, version: "2.0.0-rc.1" };
    const save = (saved: Record<string, unknown>) =>
      act(async () => {
        for (const listener of [...savedListeners]) listener(saved);
        await Promise.resolve();
      });

    async function onBeta() {
      const hook = await renderScheduled(offers(BETA, "beta"));
      expect(hook.result.current.state).toMatchObject({ status: "available", update: BETA });
      return hook;
    }

    it("withdraws the other channel's update at once and asks the new feed", async () => {
      const { result } = await onBeta();
      const answer = holdNextCheck();

      await save({ updateChannel: "stable" });
      expect(result.current.state.status).toBe("checking");

      await answer(offers(UPDATE));
      expect(result.current.state).toMatchObject({ status: "available", update: UPDATE });
      expect(result.current.channel).toBe("stable");
      expect(result.current.isModalOpen).toBe(false);
    });

    it("does not bring the withdrawn update back when the new feed cannot be reached", async () => {
      const { result } = await onBeta();
      vi.mocked(checkForUpdate).mockResolvedValueOnce(checkFails());

      await save({ updateChannel: "stable" });

      expect(result.current.state.status).toBe("idle");
    });

    it("drops the answer of a check the old channel still owes", async () => {
      const { result } = await renderScheduled(upToDate("beta"));
      const answerBeta = holdNextCheck();
      await act(async () => {
        void result.current.checkForUpdatesInBackground();
      });
      vi.mocked(checkForUpdate).mockResolvedValueOnce(upToDate());
      await save({ updateChannel: "stable" });

      await answerBeta(offers(BETA, "beta"));

      expect(result.current.state.status).toBe("idle");
    });

    it("still answers a check the user asked for before changing it", async () => {
      const { result } = await renderScheduled(upToDate());
      holdNextCheck();
      await act(async () => {
        void result.current.checkForUpdates();
      });
      vi.mocked(checkForUpdate).mockResolvedValueOnce(upToDate());

      await save({ updateChannel: "stable" });

      expect(result.current.upToDateAt).toEqual(expect.any(Number));
    });

    // The recheck went round the schedule, which took its own replaced check for one that had worked:
    // nothing looked for a stable update until the next day.
    it.each([
      ["with no check running", false],
      ["with the scheduled check still running", true],
    ])("retries on the quick schedule when the new feed cannot be reached, %s", async (_name, running) => {
      vi.useFakeTimers();
      try {
        const { result } = await onBeta();
        if (running) {
          holdNextCheck();
          await act(() => vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS));
        }
        vi.mocked(checkForUpdate).mockResolvedValueOnce(checkFails()).mockResolvedValueOnce(offers(UPDATE));

        await save({ updateChannel: "stable" });
        await act(() => vi.advanceTimersByTimeAsync(0));
        expect(result.current.state.status).toBe("idle");
        await act(() => vi.advanceTimersByTimeAsync(UPDATE_CHECK_RETRY_DELAYS_MS[0]!));

        expect(result.current.state).toMatchObject({ status: "available", update: UPDATE });
        expect(result.current.isModalOpen).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does nothing for any other saved setting, or during an install", async () => {
      const { result } = await onBeta();
      vi.mocked(checkForUpdate).mockClear();
      await save({ uiZoom: 110 });
      expect(result.current.state.status).toBe("available");

      vi.mocked(downloadAndInstallUpdate).mockReturnValue(new Promise(() => {}));
      await act(async () => {
        void result.current.downloadAndInstall(BETA);
      });
      await save({ updateChannel: "stable" });

      expect(result.current.state.status).toBe("downloading");
      expect(checkForUpdate).not.toHaveBeenCalled();
    });
  });
});
