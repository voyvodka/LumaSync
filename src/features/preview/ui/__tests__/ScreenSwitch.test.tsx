// "Show on screen" in the title bar: it says what the session is, whoever changed it — the tray, the
// bar on the screen, a window that went away — and turns it on and off.

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PREVIEW_STATUS, type PreviewSession, type PreviewSessionResult, type PreviewSessionStatusCode } from "@/shared/contracts/preview";
import type * as previewApiModule from "../../previewApi";
import { adoptPreviewSession, useFollowPreviewSession } from "../../state/previewSessionStore";
import { ScreenSwitch } from "../ScreenSwitch";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const openPreview = vi.fn<typeof previewApiModule.openPreview>();
const closePreview = vi.fn<typeof previewApiModule.closePreview>();
const getPreviewSession = vi.fn<typeof previewApiModule.getPreviewSession>();
vi.mock("../../previewApi", () => ({
  openPreview: (...args: Parameters<typeof openPreview>) => openPreview(...args),
  closePreview: (...args: Parameters<typeof closePreview>) => closePreview(...args),
  getPreviewSession: (...args: Parameters<typeof getPreviewSession>) => getPreviewSession(...args),
}));

let tell: ((session: PreviewSession) => void) | null = null;
vi.mock("../../previewEventsApi", () => ({
  listenPreviewSession: (handler: (session: PreviewSession) => void) => {
    tell = handler;
    return Promise.resolve(() => {});
  },
  listenPreviewOpenFailed: () => Promise.resolve(() => {}),
}));

const CLOSED: PreviewSession = { state: "closed" };
const LIVE = { state: "live", displayId: "display-1", ledsHeldForCapture: false } as PreviewSession;

const reply = (session: PreviewSession, code: PreviewSessionStatusCode): PreviewSessionResult => ({
  session,
  status: { code, message: "", details: null },
});

const onOpenFailed = vi.fn<(failure: string) => void>();
const never = () => {};

function Harness(props: { compact?: boolean; held?: boolean }) {
  useFollowPreviewSession(never);
  return <ScreenSwitch compact={props.compact ?? false} held={props.held ?? false} onOpenFailed={onOpenFailed} />;
}

const button = () => screen.getByRole("switch", { name: "preview:switch.label" });

async function show(props: Parameters<typeof Harness>[0] = {}) {
  const view = render(<Harness {...props} />);
  await waitFor(() => expect(getPreviewSession).toHaveBeenCalled());
  await act(async () => {});
  return view;
}

beforeEach(() => {
  tell = null;
  adoptPreviewSession(CLOSED);
  getPreviewSession.mockResolvedValue(CLOSED);
  openPreview.mockResolvedValue(reply(LIVE, PREVIEW_STATUS.OPENED));
  closePreview.mockResolvedValue(reply(CLOSED, PREVIEW_STATUS.CLOSED));
});

describe("ScreenSwitch", () => {
  it("starts off, turns the preview on with a press and off with the next", async () => {
    const user = userEvent.setup();
    await show();
    expect(button()).not.toBeChecked();

    await user.click(button());
    expect(button()).toBeChecked();
    // Only a press from the keyboard asks for the focus.
    expect(openPreview).toHaveBeenCalledWith({ focusPopup: false });

    await user.click(button());
    expect(button()).not.toBeChecked();
    expect(closePreview).toHaveBeenCalledTimes(1);
    expect(openPreview).toHaveBeenCalledTimes(1);
  });

  it("asks for the focus when it was pressed from the keyboard", async () => {
    const user = userEvent.setup();
    await show();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(openPreview).toHaveBeenCalledWith({ focusPopup: true });
  });

  it("follows a session the tray or the bar changed", async () => {
    await show();
    act(() => tell?.(LIVE));
    expect(button()).toBeChecked();
    act(() => tell?.(CLOSED));
    expect(button()).not.toBeChecked();
  });

  it("is on in a window that was loaded again over an open session", async () => {
    getPreviewSession.mockResolvedValue(LIVE);
    await show();
    expect(button()).toBeChecked();
  });

  it("stays off and says so when nothing opened", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    openPreview.mockResolvedValue(reply(CLOSED, PREVIEW_STATUS.OPEN_FAILED));
    const user = userEvent.setup();
    await show();
    await user.click(button());
    expect(button()).not.toBeChecked();
    expect(onOpenFailed).toHaveBeenCalledWith(PREVIEW_STATUS.OPEN_FAILED);
  });

  it("takes no second press while the first is on its way", async () => {
    let answer!: (result: PreviewSessionResult) => void;
    openPreview.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const user = userEvent.setup();
    await show();
    await user.click(button());
    await user.click(button());
    expect(openPreview).toHaveBeenCalledTimes(1);
    await act(async () => answer(reply(LIVE, PREVIEW_STATUS.OPENED)));
    expect(button()).toBeChecked();
  });

  it("says why nothing comes up while LED Setup is open", async () => {
    await show({ held: true });
    expect(button()).toHaveAttribute("title", "preview:switch.held");
  });

  it("is the icon alone in the compact window, with its name kept", async () => {
    await show({ compact: true });
    expect(button()).toHaveTextContent("");
    expect(button()).toHaveAttribute("title", "preview:switch.label");
  });
});
