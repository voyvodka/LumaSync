import { useState, useCallback, useEffect, useRef } from "react";

import { shellStore } from "../persistence/shellStore";
import { APP_VERSION } from "@/shared/constants/app";
import { defaultUpdateChannel, resolveUpdateChannel, type UpdateChannel } from "@/shared/contracts/shell";
import {
  UPDATER_STATUS,
  type UpdaterStatusCode,
  type UpdateMetadata,
} from "@/shared/contracts/updater";
import { updateCheckRequests } from "./updateCheckSchedule";
import { checkForUpdate, downloadAndInstallUpdate } from "./updaterApi";
import { listenUpdateDownloadProgress, type UnlistenFn } from "./updaterEventsApi";
import { useUpdateCheckFailedNotice, type UpdateCheckFailure } from "./useUpdateCheckFailedNotice";
import { readE2eBuild } from "@/features/shell/launchApi";
import { createLatestOperationGuard } from "@/shared/lib/latestOperation";
import { parseCommandError } from "@/shared/contracts/status";

export type UpdaterState =
  | { status: "idle" }
  /** `offered` is an update put off earlier: a check that fails does not withdraw it. */
  | { status: "checking"; offered?: UpdateMetadata }
  | { status: "available"; update: UpdateMetadata }
  | {
      status: "downloading";
      update: UpdateMetadata;
      progress: number;
      downloadedBytes: number;
      totalBytes: number;
      bytesPerSecond: number;
      etaSeconds: number | null;
    }
  | { status: "installing"; update: UpdateMetadata }
  /** `phase` decides the wording: a check that failed for any reason, coded or
   *  not, is not a failed installation. `message` is the raw backend detail,
   *  which for a failed check embeds the feed URL and must not be the headline. */
  | {
      status: "error";
      phase: UpdaterErrorPhase;
      code?: UpdaterStatusCode;
      message: string;
      /** "Try again" pressed: the prompt stays up and its button says it is checking. */
      retrying?: boolean;
      /** Closing the error goes back to it. */
      offered?: UpdateMetadata;
    };

export type UpdaterErrorPhase = "check" | "install";

/** `background` is a check nobody asked for; it never opens the modal on failure. */
type UpdateCheckTrigger = "user" | "background";

/**
 * What a background check came to, for the schedule that runs it: `failed`
 * retries sooner, `done` waits a full interval, and `off` stops the schedule.
 */
export type BackgroundCheckOutcome = "done" | "failed" | "off";

/** The update a check that starts in `state` has to keep. */
function offeredIn(state: UpdaterState): UpdateMetadata | undefined {
  if (state.status === "available") return state.update;
  return state.status === "checking" || state.status === "error" ? state.offered : undefined;
}

/** Rendered as a badge, so it is refreshed from the store before every check.
 * Rust reads the same field to pick the endpoint and echoes it back — a
 * disagreement between the two reads is a bug this surfaces rather than hides. */
async function readUpdateChannel(): Promise<UpdateChannel> {
  try {
    const state = await shellStore.load();
    return resolveUpdateChannel(state.updateChannel, APP_VERSION);
  } catch (err) {
    console.error("[LumaSync] update channel read failed; using default:", err);
    return defaultUpdateChannel(APP_VERSION);
  }
}

export function useAutoUpdater() {
  const [state, renderState] = useState<UpdaterState>({ status: "idle" });
  // Written with the state rather than on the next render: a check, an answer and a press can meet
  // before one, and each has to see what the other did.
  const stateRef = useRef(state);
  const setState = useCallback((next: UpdaterState) => {
    stateRef.current = next;
    renderState(next);
  }, []);
  const [channel, setChannel] = useState<UpdateChannel>(() => defaultUpdateChannel(APP_VERSION));
  // Hides the status that was dismissed, not the updater. Setting `idle`
  // instead hid nothing — the progress listener kept writing `downloading`.
  const [dismissedStatus, renderDismissedStatus] = useState<UpdaterState["status"] | null>(null);
  const dismissedStatusRef = useRef(dismissedStatus);
  const setDismissedStatus = useCallback((next: UpdaterState["status"] | null) => {
    dismissedStatusRef.current = next;
    renderDismissedStatus(next);
  }, []);
  // An up-to-date answer leaves the state at `idle`, which is also "never
  // checked"; without this a check the user asked for said nothing at all.
  const [upToDateAt, setUpToDateAt] = useState<number | null>(null);
  // Any check that got an answer, asked for or not: Settings says when the feed was last read.
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const lastStartRef = useRef<number>(0);
  const checkGuardRef = useRef(createLatestOperationGuard());
  /** Who asked for the check in flight, so the one that replaces it still answers them. */
  const runningRef = useRef<UpdateCheckTrigger | null>(null);
  /** Rust gives the update it found to one install attempt: another needs a check that got an answer. */
  const spentRef = useRef(false);

  const {
    notice: checkFailedNotice,
    report: reportCheckFailed,
    hold: holdCheckFailed,
    clear: clearCheckFailed,
  } = useUpdateCheckFailedNotice();

  // A check that lost to a later one reports `done`: the later one answers for both.
  const runCheck = useCallback(
    async (trigger: UpdateCheckTrigger): Promise<"done" | "failed"> => {
      // The startup check and a Retry press can be in flight together and resolve
      // in either order; without this the older answer lands last and wins.
      const isLatest = checkGuardRef.current.begin();
      runningRef.current = trigger;
      const current = stateRef.current;
      const offered = offeredIn(current);
      // A background re-check while an update is on offer keeps offering it
      // until a newer answer lands, so the status bar item never blinks out.
      const keepsOffer = trigger === "background" && current.status === "available";
      // At the press, not after the channel read: the button answers the moment it is pressed.
      if (trigger === "user") {
        // "Try again" on the prompt keeps it up while it checks, rather than closing it and opening a
        // new one a moment later with the answer.
        const retrying = current.status === "error" && dismissedStatusRef.current !== "error";
        setState(retrying ? { ...current, retrying: true } : { status: "checking", offered });
        setDismissedStatus(null);
        holdCheckFailed();
        setUpToDateAt(null);
      } else if (!keepsOffer) {
        setState({ status: "checking" });
      }

      const storedChannel = await readUpdateChannel();
      if (!isLatest()) return "done";
      setChannel(storedChannel);

      // A background failure is logged and offered as a notice; only a check the
      // user asked for may put the modal over the window.
      const fail = (failure: UpdateCheckFailure): "failed" => {
        runningRef.current = null;
        if (trigger === "background") {
          if (!keepsOffer) setState({ status: "idle" });
          reportCheckFailed(failure);
          return "failed";
        }
        clearCheckFailed();
        // Back on offer already: the prompt was closed while its retry ran.
        if (stateRef.current.status === "available") return "failed";
        setState({ status: "error", phase: "check", ...failure, offered });
        return "failed";
      };

      try {
        const response = await checkForUpdate();
        if (!isLatest()) return "done";
        // Rust's answer wins over the store read above: it is what actually
        // chose the endpoint the result came from.
        setChannel(response.channel);

        if (response.status.code === UPDATER_STATUS.UPDATE_AVAILABLE && response.update) {
          spentRef.current = false;
          setCheckedAt(Date.now());
          clearCheckFailed();
          // A background check only changes what the status bar offers, and never puts the prompt over
          // the window; one the user has opened meanwhile stays up.
          const prompted = stateRef.current.status === "available" && dismissedStatusRef.current !== "available";
          if (trigger === "background" && !prompted) setDismissedStatus("available");
          setState({ status: "available", update: response.update });
        } else if (response.status.code === UPDATER_STATUS.UP_TO_DATE) {
          spentRef.current = false;
          setCheckedAt(Date.now());
          clearCheckFailed();
          setState({ status: "idle" });
          if (trigger === "user") setUpToDateAt(Date.now());
        } else {
          console.warn(`[LumaSync] update check failed (${trigger}):`, {
            code: response.status.code,
            message: response.status.message,
          });
          return fail({ code: response.status.code, message: response.status.message });
        }
        runningRef.current = null;
        return "done";
      } catch (err) {
        if (!isLatest()) return "done";
        // The command never rejects; this is the invoke layer itself failing —
        // an unregistered command, or a window torn down mid-check.
        console.error(`[LumaSync] update check rejected (${trigger}):`, err);
        return fail({ message: parseCommandError(err).message });
      }
    },
    [holdCheckFailed, reportCheckFailed, clearCheckFailed, setState, setDismissedStatus],
  );

  /** A check the user asked for: Retry, the Software update button, the notice. */
  const checkForUpdates = useCallback(async () => {
    await runCheck("user");
  }, [runCheck]);

  const checkForUpdatesInBackground = useCallback(async (): Promise<BackgroundCheckOutcome> => {
    // The e2e binary drives the real window; whatever the live feed answers
    // would land over the screens a spec is asserting on.
    if (await readE2eBuild()) {
      console.info("[LumaSync] e2e build: background update checks skipped");
      return "off";
    }
    // Never on top of a check in flight, a download or install, or a prompt the
    // user is reading. An update put off with "Later" is re-checked, so a newer
    // one replaces it in the status bar; it does not reopen the prompt.
    const busy = stateRef.current.status;
    if (busy === "checking" || busy === "downloading" || busy === "installing") return "done";
    if (busy === "available" && dismissedStatusRef.current !== "available") return "done";
    // An error the prompt still shows is the user's to answer.
    if (busy === "error" && dismissedStatusRef.current !== "error") return "done";
    return runCheck("background");
  }, [runCheck]);

  // The offer came from the feed just left, so it goes at once, and the new one is asked: for the
  // user when their check was running, by the schedule otherwise, which retries it if it fails.
  const recheckForChannel = useCallback(() => {
    const { status } = stateRef.current;
    if (status === "downloading" || status === "installing") return;
    const askedByUser = runningRef.current === "user";
    checkGuardRef.current.begin();
    runningRef.current = null;
    setState({ status: "idle" });
    if (askedByUser) void runCheck("user");
    else updateCheckRequests.emit();
  }, [runCheck, setState]);

  // On the saved value: Rust reads the channel off disk.
  useEffect(
    () =>
      shellStore.onSaved((saved) => {
        if ("updateChannel" in saved) recheckForChannel();
      }),
    [recheckForChannel],
  );

  const downloadAndInstall = useCallback(async (update: UpdateMetadata) => {
    let unlisten: UnlistenFn | undefined;
    // A check in flight has nothing more to say; its answer would take the prompt off the install.
    checkGuardRef.current.begin();
    runningRef.current = null;
    spentRef.current = true;
    setDismissedStatus(null);
    try {
      let total = 0;
      lastStartRef.current = Date.now();

      setState({
        status: "downloading",
        update,
        progress: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        bytesPerSecond: 0,
        etaSeconds: null,
      });

      unlisten = await listenUpdateDownloadProgress((progress) => {
        const { downloadedBytes, totalBytes, finished } = progress;
        if (finished) {
          setState({ status: "installing", update });
          return;
        }
        if (totalBytes) total = totalBytes;
        const elapsedMs = Math.max(1, Date.now() - lastStartRef.current);
        const bytesPerSecond = Math.round((downloadedBytes / elapsedMs) * 1000);
        const remaining = total > 0 ? Math.max(0, total - downloadedBytes) : 0;
        const etaSeconds =
          total > 0 && bytesPerSecond > 0 ? Math.max(0, Math.round(remaining / bytesPerSecond)) : null;
        setState({
          status: "downloading",
          update,
          progress: total > 0 ? Math.round((downloadedBytes / total) * 100) : 0,
          downloadedBytes,
          totalBytes: total,
          bytesPerSecond,
          etaSeconds,
        });
      });

      const response = await downloadAndInstallUpdate();
      if (response.status.code === UPDATER_STATUS.INSTALL_STARTED) {
        // The backend is already restarting the app. Said here as well as by
        // the `finished` event, so a missed event cannot leave the modal on a
        // download bar until the window goes away.
        setState({ status: "installing", update });
      } else {
        setState({
          status: "error",
          phase: "install",
          code: response.status.code,
          message: response.status.message,
        });
      }
    } catch (err) {
      const message = parseCommandError(err).message;
      setState({ status: "error", phase: "install", message });
    } finally {
      unlisten?.();
    }
  }, [setState, setDismissedStatus]);

  // A download cannot be put away: download and install are one backend call,
  // so a hidden download used to relaunch the app when it finished, unasked.
  const dismiss = useCallback(() => {
    const current = stateRef.current;
    if (current.status === "downloading" || current.status === "installing") return;
    if (current.status === "error" && current.offered) {
      setDismissedStatus("available");
      setState({ status: "available", update: current.offered });
      return;
    }
    setDismissedStatus(current.status);
    // The update is still out there, only no longer Rust's to install: found again, it is back on offer.
    if (current.status === "error" && spentRef.current) updateCheckRequests.emit();
  }, [setState, setDismissedStatus]);

  /** Brings back an update put off with "Later" or found in the background. */
  const showUpdate = useCallback(() => {
    setDismissedStatus(null);
  }, [setDismissedStatus]);

  // Dev-only escape hatch for testing the 4 modal states without a real updater endpoint.
  // Kept permanently in DEV so the panel remains usable across sessions.
  const devSetState = useCallback((next: UpdaterState) => {
    if (!import.meta.env.DEV) return;
    setDismissedStatus(null);
    setState(next);
  }, [setState, setDismissedStatus]);

  const isModalOpen = state.status !== dismissedStatus;

  return {
    state,
    channel,
    isModalOpen,
    checkForUpdates,
    checkForUpdatesInBackground,
    checkFailedNotice,
    upToDateAt,
    checkedAt,
    downloadAndInstall,
    dismiss,
    showUpdate,
    devSetState,
  };
}
