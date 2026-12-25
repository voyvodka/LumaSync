// The tray's "Show LEDs on Screen" runs in Rust, which tells this window when it opened nothing:
// through the real follower, the real notice hook and the real notice queue and slot; only the
// Tauri-facing modules are faked. A refused open used to leave the user with nothing at all.

import { act, render, screen, waitFor } from "@testing-library/react";
import { PREVIEW_STATUS, type PreviewSessionResult } from "@/shared/contracts/preview";
import { useMemo } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useFollowPreviewSession } from "@/features/preview/state/previewSessionStore";
import {
  PREVIEW_OPEN_NOTICE_MS,
  usePreviewOpenNotice,
} from "@/features/preview/state/usePreviewOpenNotice";

import { buildShellNotices } from "../notices/buildShellNotices";
import { ShellNoticeSlot } from "../notices/ShellNoticeSlot";
import { useShellNoticeQueue } from "../notices/useShellNoticeQueue";
import { keyT, makeHandlers, QUIET_INPUT } from "../notices/__tests__/noticeFixtures";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

let refused: ((result: PreviewSessionResult) => void) | null = null;
vi.mock("@/features/preview/previewEventsApi", () => ({
  listenPreviewSession: () => Promise.resolve(() => {}),
  listenPreviewOpenFailed: (cb: (result: PreviewSessionResult) => void) => {
    refused = cb;
    return Promise.resolve(() => {});
  },
}));
vi.mock("@/features/preview/previewApi", () => ({
  getPreviewSession: () => Promise.resolve({ state: "closed" }),
}));

function Harness() {
  const preview = usePreviewOpenNotice();
  useFollowPreviewSession(preview.report);
  const candidates = useMemo(
    () => buildShellNotices({ ...QUIET_INPUT, uiMode: "full", previewOpenFailure: preview.notice }, handlers, keyT),
    [preview.notice],
  );
  const queue = useShellNoticeQueue(candidates, { suppressed: false });
  return <ShellNoticeSlot variant="full" queue={queue} suppressed={false} />;
}

const handlers = makeHandlers();

async function refuseTheTraysPress(code: typeof PREVIEW_STATUS.OPEN_FAILED | typeof PREVIEW_STATUS.DISPLAY_NOT_FOUND) {
  render(<Harness />);
  await waitFor(() => expect(refused).not.toBeNull());
  await act(async () => {
    refused?.({ session: { state: "closed" }, status: { code, message: "", details: "webview" } });
  });
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}

describe("tray Show LEDs on Screen — a refused open is reported", () => {
  beforeEach(() => {
    refused = null;
    setVisibility("visible");
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    [PREVIEW_STATUS.OPEN_FAILED, "failed"],
    [PREVIEW_STATUS.DISPLAY_NOT_FOUND, "noDisplay"],
  ] as const)("raises a toast on %s", async (code, message) => {
    await refuseTheTraysPress(code);

    expect(await screen.findByTestId("preview-open-failed-notice")).toHaveTextContent(
      `shell:notices.messages.previewOpenFailed.${message}`,
    );
  });

  it("holds the toast while the main window is hidden, then lets it expire", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setVisibility("hidden");

    await refuseTheTraysPress(PREVIEW_STATUS.OPEN_FAILED);
    await screen.findByTestId("preview-open-failed-notice");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PREVIEW_OPEN_NOTICE_MS * 3);
    });
    expect(screen.getByTestId("preview-open-failed-notice")).toBeInTheDocument();

    setVisibility("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(PREVIEW_OPEN_NOTICE_MS);
    });
    // The strip closes with it inside; its Reveal lets it go 400 ms later.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });
    expect(screen.queryByTestId("preview-open-failed-notice")).toBeNull();
  });
});
