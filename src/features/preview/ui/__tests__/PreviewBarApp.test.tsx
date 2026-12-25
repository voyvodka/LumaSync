// PreviewBarApp — the bar over the lit screen: the user's own screen and six pictures. It changes no
// light by itself, says its own size, and leaves where it stands and whether it is open to Rust.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  PREVIEW_STATUS,
  type LatencyResult,
  type PreviewSession,
  type PreviewSessionResult,
  type PreviewSessionStatusCode,
} from "@/shared/contracts/preview";
import type * as previewApiModule from "../../previewApi";
import type * as windowApiModule from "@/features/shell/windowApi";
import { PreviewBarApp } from "../PreviewBarApp";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, vars?: { value?: number }) => (key === "common:percent" ? `${vars?.value}%` : key),
  }),
}));

const closePreview = vi.fn<typeof previewApiModule.closePreview>();
const getPreviewSession = vi.fn<typeof previewApiModule.getPreviewSession>();
const startPreviewScene = vi.fn<typeof previewApiModule.startPreviewScene>();
const stopPreviewScene = vi.fn<typeof previewApiModule.stopPreviewScene>();
const setPreviewSceneBrightness = vi.fn<typeof previewApiModule.setPreviewSceneBrightness>();
const setPreviewSceneBlackBorders = vi.fn<typeof previewApiModule.setPreviewSceneBlackBorders>();
const fitPreviewBar = vi.fn<typeof previewApiModule.fitPreviewBar>();
const expandPreviewBar = vi.fn<typeof previewApiModule.expandPreviewBar>();
vi.mock("../../previewApi", () => ({
  closePreview: (...args: Parameters<typeof closePreview>) => closePreview(...args),
  getPreviewSession: (...args: Parameters<typeof getPreviewSession>) => getPreviewSession(...args),
  startPreviewScene: (...args: Parameters<typeof startPreviewScene>) => startPreviewScene(...args),
  stopPreviewScene: (...args: Parameters<typeof stopPreviewScene>) => stopPreviewScene(...args),
  setPreviewSceneBrightness: (...args: Parameters<typeof setPreviewSceneBrightness>) => setPreviewSceneBrightness(...args),
  setPreviewSceneBlackBorders: (...args: Parameters<typeof setPreviewSceneBlackBorders>) => setPreviewSceneBlackBorders(...args),
  fitPreviewBar: (...args: Parameters<typeof fitPreviewBar>) => fitPreviewBar(...args),
  expandPreviewBar: (...args: Parameters<typeof expandPreviewBar>) => expandPreviewBar(...args),
}));

const dragCurrentWindow = vi.fn<typeof windowApiModule.dragCurrentWindow>();
vi.mock("@/features/shell/windowApi", () => ({ dragCurrentWindow: () => dragCurrentWindow() }));

/** The bar's `preview://session` handler, so a test can play Rust's event. */
let tell: ((session: PreviewSession) => void) | null = null;
let sample: ((result: LatencyResult) => void) | null = null;
let listenFails = false;
vi.mock("../../previewEventsApi", () => ({
  listenPreviewSession: (handler: (session: PreviewSession) => void) => {
    if (listenFails) return Promise.reject(new Error("listen refused"));
    tell = handler;
    return Promise.resolve(() => {});
  },
  listenLatency: (handler: (result: LatencyResult) => void) => {
    sample = handler;
    return Promise.resolve(() => {});
  },
}));

const LIVE = {
  state: "live",
  displayId: "display-1",
  bar: { open: true, opensUp: false, side: "center", narrow: false },
  ledsHeldForCapture: false,
  lights: { strip: "lit", hue: "lit" },
  sceneStarting: false,
} satisfies PreviewSession;
const SPIRAL = {
  ...LIVE,
  state: "scene",
  scene: "spiral",
  sceneBrightness: 0.6,
  sceneBlackBorders: false,
} satisfies PreviewSession;
const SMALL = { ...LIVE, bar: { ...LIVE.bar, open: false } } satisfies PreviewSession;

function reply(code: PreviewSessionStatusCode): PreviewSessionResult {
  return { session: { state: "closed" }, status: { code, message: "", details: null } };
}

const tile = (choice: string) => screen.getByTestId(`bar-${choice}`);

async function show(session: PreviewSession = LIVE) {
  getPreviewSession.mockResolvedValue(session);
  const view = render(<PreviewBarApp />);
  if (session.state !== "closed") await screen.findByTestId(session.bar.open ? "preview-bar" : "bar-small");
  return view;
}

beforeEach(() => {
  tell = null;
  sample = null;
  listenFails = false;
  closePreview.mockResolvedValue(reply(PREVIEW_STATUS.CLOSED));
  startPreviewScene.mockResolvedValue(reply(PREVIEW_STATUS.SCENE_STARTED));
  stopPreviewScene.mockResolvedValue(reply(PREVIEW_STATUS.SCENE_STOPPED));
  setPreviewSceneBrightness.mockResolvedValue(reply(PREVIEW_STATUS.SCENE_UPDATED));
  setPreviewSceneBlackBorders.mockResolvedValue(reply(PREVIEW_STATUS.SCENE_UPDATED));
  fitPreviewBar.mockResolvedValue(undefined);
  expandPreviewBar.mockResolvedValue(undefined);
  dragCurrentWindow.mockResolvedValue(undefined);
});

describe("the seven tiles", () => {
  it("are the user's own screen, marked, and the six pictures", async () => {
    await show();
    const tiles = within(screen.getByRole("group", { name: "preview:pictures.label" })).getAllByRole("button");
    expect(tiles).toHaveLength(7);
    expect(tiles.map((it) => it.getAttribute("aria-pressed"))).toEqual(["true", ...Array<string>(6).fill("false")]);
    expect(startPreviewScene).not.toHaveBeenCalled();
    expect(stopPreviewScene).not.toHaveBeenCalled();
  });

  it("play a picture, and another in its place with no stop in between", async () => {
    const user = userEvent.setup();
    await show();
    await user.click(tile("edgeTour"));
    expect(startPreviewScene).toHaveBeenCalledWith("edgeTour");

    act(() => tell?.(SPIRAL));
    expect(tile("spiral")).toHaveAttribute("aria-pressed", "true");
    expect(tile("own")).toHaveAttribute("aria-pressed", "false");
    await user.click(tile("sunset"));
    expect(startPreviewScene).toHaveBeenLastCalledWith("sunset");
    expect(stopPreviewScene).not.toHaveBeenCalled();
  });

  it.each(["own", "spiral"])("stop the picture with a press on %s", async (choice) => {
    const user = userEvent.setup();
    await show(SPIRAL);
    await user.click(tile(choice));
    expect(stopPreviewScene).toHaveBeenCalledTimes(1);
    expect(startPreviewScene).not.toHaveBeenCalled();
  });

  it("do nothing with a press on the user's own screen while it is there", async () => {
    const user = userEvent.setup();
    await show();
    await user.click(tile("own"));
    expect(stopPreviewScene).not.toHaveBeenCalled();
  });

  // An arrow must never throw a picture over the whole screen.
  it("are one tab stop: the arrows move and only Enter picks", async () => {
    const user = userEvent.setup();
    await show();
    act(() => tile("own").focus());
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(tile("spiral")).toHaveFocus();
    expect(startPreviewScene).not.toHaveBeenCalled();
    await user.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    expect(tile("latency")).toHaveFocus();
    await user.keyboard("{Home}{End}{Enter}");
    expect(startPreviewScene.mock.calls).toEqual([["latency"]]);
  });

  it("send every press at once, and take the last one's answer", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const answers: ((result: PreviewSessionResult) => void)[] = [];
    startPreviewScene.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const user = userEvent.setup();
    await show();
    await user.click(tile("spiral"));
    expect(tile("spiral")).toHaveAttribute("data-pending");
    await user.click(tile("sunset"));
    expect(startPreviewScene.mock.calls).toEqual([["spiral"], ["sunset"]]);

    // The first one was overtaken: what became of it is not said.
    await act(async () => answers[0]?.(reply(PREVIEW_STATUS.SCENE_START_FAILED)));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(tile("sunset")).toHaveAttribute("data-pending");
    await act(async () => answers[1]?.(reply(PREVIEW_STATUS.SCENE_NO_OUTPUT)));
    expect(screen.getByRole("alert")).toHaveTextContent("preview:status.PREVIEW_SCENE_NO_OUTPUT");
    expect(tile("sunset")).not.toHaveAttribute("data-pending");
  });

  it("can be called back while a picture is still on its way", async () => {
    startPreviewScene.mockImplementation(() => new Promise(() => {}));
    const user = userEvent.setup();
    await show();
    await user.click(tile("spiral"));
    await user.click(tile("own"));
    expect(stopPreviewScene).toHaveBeenCalledTimes(1);
  });
});

describe("ways out", () => {
  it("× turns it off", async () => {
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByRole("button", { name: "preview:bar.close" }));
    expect(closePreview).toHaveBeenCalledTimes(1);
  });

  it("Escape brings the own screen back first, and turns it off second", async () => {
    const user = userEvent.setup();
    await show(SPIRAL);
    await user.keyboard("{Escape}");
    expect(stopPreviewScene).toHaveBeenCalledTimes(1);
    expect(closePreview).not.toHaveBeenCalled();

    act(() => tell?.(LIVE));
    await user.keyboard("{Escape}");
    expect(closePreview).toHaveBeenCalledTimes(1);
  });

  it("says a window survived the close", async () => {
    closePreview.mockResolvedValue(reply(PREVIEW_STATUS.CLOSE_FAILED));
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByTestId("bar-close"));
    expect(await screen.findByRole("alert")).toHaveTextContent("preview:status.PREVIEW_CLOSE_FAILED");
  });

  // Tab goes from the tiles to the settings and then to ×.
  it("× comes last with Tab", async () => {
    const user = userEvent.setup();
    await show(SPIRAL);
    act(() => tile("spiral").focus());
    await user.tab();
    expect(screen.getByTestId("bar-brightness")).toHaveFocus();
    await user.tab();
    expect(screen.getByTestId("bar-close")).toHaveFocus();
  });
});

describe("the playing picture's row", () => {
  it("is not there on the user's own screen", async () => {
    await show();
    expect(screen.queryByTestId("bar-settings")).toBeNull();
  });

  it("dims the picture alone", async () => {
    await show(SPIRAL);
    expect(screen.getByText("60%")).toBeInTheDocument();
    expect(screen.queryByTestId("bar-black-bars")).toBeNull();
    expect(screen.queryByTestId("bar-delay")).toBeNull();
    fireEvent.change(screen.getByRole("slider", { name: "common:mode.brightness" }), { target: { value: "25" } });
    await waitFor(() => expect(setPreviewSceneBrightness).toHaveBeenCalledWith(0.25));
  });

  // The switch shows the session's value: a flip that did not apply never moves it.
  it("flips the black bars on the letterbox, as Rust answers", async () => {
    const letterbox = { ...SPIRAL, scene: "letterbox", sceneBlackBorders: true } satisfies PreviewSession;
    const user = userEvent.setup();
    await show(letterbox);
    const bars = screen.getByTestId("bar-black-bars");
    await user.click(bars);
    expect(setPreviewSceneBlackBorders).toHaveBeenCalledWith(false);
    expect(bars).toBeChecked();
    act(() => tell?.({ ...letterbox, sceneBlackBorders: false }));
    expect(bars).not.toBeChecked();
  });

  it("says the delay on the latency picture, once there is one", async () => {
    await show({ ...SPIRAL, scene: "latency" });
    const value = screen.getByTestId("bar-delay");
    expect(value).toHaveTextContent("preview:latency.measuring");
    await waitFor(() => expect(sample).not.toBeNull());
    act(() => sample?.({ samplesMs: [], medianMs: 0, dropped: 4 }));
    expect(value).toHaveTextContent("preview:latency.unseen");
    act(() => sample?.({ samplesMs: [20, 26, 23], medianMs: 23.4, dropped: 4 }));
    expect(value).toHaveTextContent("preview:latency.value");
  });

  // A card beside it would be cut off by the window, which is as large as the bar.
  it("explains itself in the bar's own line", async () => {
    const user = userEvent.setup();
    await show({ ...SPIRAL, scene: "latency" });
    const about = screen.getByRole("button", { name: "preview:latency.about" });
    await user.click(about);
    expect(screen.getByTestId("bar-line")).toHaveTextContent("preview:latency.info");
    expect(about).toHaveAttribute("aria-expanded", "true");
    await user.click(about);
    expect(screen.queryByTestId("bar-line")).toBeNull();
  });
});

describe("small", () => {
  it("opens with a press", async () => {
    const user = userEvent.setup();
    await show(SMALL);
    expect(screen.queryByTestId("preview-bar")).toBeNull();
    await user.click(screen.getByRole("button", { name: "preview:bar.pictures" }));
    expect(expandPreviewBar).toHaveBeenCalledTimes(1);
    act(() => tell?.(LIVE));
    expect(screen.getByTestId("preview-bar")).toBeInTheDocument();
  });

  it("is dragged away without opening", async () => {
    await show(SMALL);
    const small = screen.getByTestId("bar-small");
    fireEvent.pointerDown(small, { button: 0, buttons: 1, clientX: 40, clientY: 20 });
    fireEvent.pointerMove(small, { buttons: 1, clientX: 42, clientY: 21 });
    expect(dragCurrentWindow).not.toHaveBeenCalled();
    fireEvent.pointerMove(small, { buttons: 1, clientX: 50, clientY: 24 });
    fireEvent.pointerMove(small, { buttons: 1, clientX: 60, clientY: 24 });
    expect(dragCurrentWindow).toHaveBeenCalledTimes(1);
    expect(expandPreviewBar).not.toHaveBeenCalled();
  });
});

describe("the session", () => {
  it("draws nothing before the first answer and after the session", async () => {
    let answer!: (session: PreviewSession) => void;
    getPreviewSession.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const { container } = render(<PreviewBarApp />);
    expect(container).toBeEmptyDOMElement();
    await waitFor(() => expect(tell).not.toBeNull());
    await act(async () => answer(LIVE));
    expect(screen.getByTestId("preview-bar")).toBeInTheDocument();
    act(() => tell?.({ state: "closed" }));
    expect(container).toBeEmptyDOMElement();
  });

  // An event that lands before the mount read is newer than it.
  it("keeps an event that arrived before the session read", async () => {
    let answer!: (session: PreviewSession) => void;
    getPreviewSession.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    render(<PreviewBarApp />);
    await waitFor(() => expect(tell).not.toBeNull());
    act(() => tell?.(SPIRAL));
    await act(async () => answer(LIVE));
    expect(tile("spiral")).toHaveAttribute("aria-pressed", "true");
  });

  it("still reads the session when its listener cannot be set up", async () => {
    listenFails = true;
    vi.spyOn(console, "error").mockImplementation(() => {});
    await show(SPIRAL);
    expect(tile("spiral")).toHaveAttribute("aria-pressed", "true");
  });

  // Linux and Windows before 2004: the twin is off screen while Ambilight captures.
  it("says why the LEDs are not on screen", async () => {
    await show({ ...LIVE, ledsHeldForCapture: true });
    expect(screen.getByRole("status")).toHaveTextContent("preview:bar.ledsHeld");
  });

  it("says which light gets nothing, and names it on the small bar too", async () => {
    const trouble = { strip: "notConnected", hue: "lit" } as const;
    await show({ ...LIVE, lights: trouble });
    expect(screen.getByRole("alert")).toHaveTextContent("preview:lights.strip.notConnected · preview:lights.hue.lit");
    act(() => tell?.({ ...SMALL, lights: trouble }));
    expect(screen.getByTestId("bar-small")).toHaveTextContent("preview:lights.strip.notConnected");
    act(() => tell?.({ ...SMALL, lights: { strip: "ready", hue: "ready" } }));
    expect(screen.getByTestId("bar-small")).toHaveTextContent("preview:bar.pictures");
  });

  it("says quietly that the lights are off", async () => {
    await show({ ...LIVE, lights: { strip: "ready", hue: "off" } });
    expect(screen.getByRole("status")).toHaveTextContent("preview:lights.off");
  });

  it("opens its rows upwards in the lower half of the screen", async () => {
    const { container } = await show({ ...SPIRAL, bar: { ...LIVE.bar, opensUp: true, side: "right" } });
    expect(container.firstElementChild).toHaveAttribute("data-up");
    expect(container.firstElementChild).toHaveAttribute("data-side", "right");
  });
});

it("says how large it is, and again when that changes", async () => {
  const size = { width: 774, height: 80 };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ ...size }) as DOMRect);
  let changed: (() => void) | undefined;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        changed = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  await show();
  expect(fitPreviewBar).toHaveBeenCalledWith({ width: 774, height: 80 });
  await act(async () => {});
  size.height = 152;
  act(() => changed?.());
  await waitFor(() => expect(fitPreviewBar).toHaveBeenLastCalledWith({ width: 774, height: 152 }));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
