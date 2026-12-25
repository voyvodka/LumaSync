/**
 * Compact beside the tray icon, over the real mode hook, animator and geometry. The frame is a double, and
 * `rust` does to it what `src-tauri/src/tray/beside.rs` does; that half has its own tests there.
 */

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BesideAnswer, BesideNews, ShellState, UIMode } from "@/shared/contracts/shell";

import { useBesideIcon } from "../useBesideIcon";
import { useUIMode } from "../useUIMode";
import { framedUiMode, noteFrame, persistWindowState, schedulePersistWindowState } from "../windowGeometry";
import {
  availableMonitorsMock,
  backend,
  innerSizeMock,
  makePersistedState,
  outerPositionMock,
  outerSizeMock,
  scaleFactorMock,
  setMinSizeMock,
  setPositionMock,
  setSizeMock,
  setupPersistedState,
} from "./support/windowTestHarness";

const harness = await vi.hoisted(() => import("./support/windowTestHarness"));

vi.mock("@tauri-apps/api/core", () => harness.tauriCoreModule);
vi.mock("@tauri-apps/api/window", () => harness.tauriWindowModule);
vi.mock("@tauri-apps/api/event", () => harness.tauriEventModule);
vi.mock("../launchApi", () => harness.launchApiModule);
vi.mock("../windowApi", () => ({ setCurrentWebviewZoom: () => Promise.resolve() }));

type Frame = { x: number; y: number; width: number; height: number };

const rust = vi.hoisted(() => ({
  hear: (_news: { turn: number; state: string }) => {},
  answers: [] as unknown[],
  answer: (_turn: number, _answer: unknown): boolean => true,
  leave: (): boolean => true,
}));
vi.mock("../besideEventsApi", () => ({
  listenBeside: (handler: typeof rust.hear) => {
    rust.hear = handler;
    return Promise.resolve(() => {});
  },
}));
vi.mock("../besideApi", () => ({
  answerBeside: (turn: number, answer: unknown) => {
    rust.answers.push(answer);
    return Promise.resolve(rust.answer(turn, answer));
  },
  leaveBeside: () => Promise.resolve(rust.leave()),
}));

const OWN: Record<UIMode, Frame> = {
  full: { x: 200, y: 100, width: 1100, height: 700 },
  compact: { x: 40, y: 500, width: 320, height: 480 },
};
const BESIDE: Frame = { x: 1556, y: 540, width: 320, height: 480 };

let frame: Frame;
let before: Frame | null;

function holds(next: Frame): void {
  frame = next;
}

/** The page as the user left it: hidden, in `mode`, with that as the saved one. */
async function closedIn(mode: UIMode, saved: Partial<ShellState> = {}, holdsWork = () => false) {
  setupPersistedState(makePersistedState({ uiMode: mode, windowCenterX: 750, windowCenterY: 450, ...saved }));
  holds(OWN[mode]);
  noteFrame(mode, 1);
  const view = renderHook(() => {
    const ui = useUIMode();
    useBesideIcon({ holdsWork, beginVisit: ui.beginVisit, endVisit: ui.endVisit });
    return ui;
  });
  act(() => view.result.current.openIn(mode, false));
  await waitFor(() => expect(view.result.current.currentMode).toBe(mode));
  return view.result;
}

type Page = Awaited<ReturnType<typeof closedIn>>;

const news = (turn: number, state: BesideNews["state"]) => act(async () => rust.hear({ turn, state }));

async function click(page: Page, turn = 1) {
  await news(turn, "asked");
  await waitFor(() => expect(rust.answers[rust.answers.length - 1]).toEqual({ kind: "show" }));
  expect(page.current.currentMode).toBe("compact");
}

async function close(turn = 1) {
  if (before) holds(before);
  before = null;
  await news(turn, "over");
}

const saved = () => backend.state() as unknown as ShellState;

beforeEach(() => {
  harness.resetWindowHarness();
  sessionStorage.clear();
  before = null;
  rust.answers = [];
  rust.answer = (_turn, answer) => {
    if ((answer as BesideAnswer).kind === "place") {
      before = frame;
      holds(BESIDE);
    }
    return true;
  };
  rust.leave = () => {
    if (before) holds(before);
    before = null;
    return true;
  };
  outerPositionMock.mockImplementation(() => Promise.resolve({ x: frame.x, y: frame.y }));
  outerSizeMock.mockImplementation(() => Promise.resolve({ width: frame.width, height: frame.height }));
  innerSizeMock.mockImplementation(() => Promise.resolve({ width: frame.width, height: frame.height }));
  setSizeMock.mockImplementation((size) => Promise.resolve(holds({ ...frame, ...(size as { width: number; height: number }) })));
  setPositionMock.mockImplementation((at) => Promise.resolve(holds({ ...frame, ...(at as { x: number; y: number }) })));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("compact beside the tray icon", () => {
  it.each<UIMode>(["full", "compact"])("is laid out before it is shown, and %s is back once it closes", async (mode) => {
    const page = await closedIn(mode);
    const writes = backend.patches().length;

    await click(page);
    expect(rust.answers).toEqual([{ kind: "place", width: 320, height: 480, minWidth: 320, minHeight: 460 }, { kind: "show" }]);
    expect(framedUiMode()).toBe("compact");
    expect(page.current.isContentVisible).toBe(true);

    await close();
    await waitFor(() => expect(page.current.currentMode).toBe(mode));
    expect(framedUiMode()).toBe(mode);
    expect(frame).toEqual(OWN[mode]);
    // The floor of the window it is again: Rust had lowered it.
    const floor = { full: { width: 800, height: 560 }, compact: { width: 320, height: 460 } }[mode];
    await waitFor(() => expect(setMinSizeMock.mock.lastCall?.[0]).toMatchObject(floor));
    expect(backend.patches().length, "nothing of the visit is saved").toBe(writes);
  });

  it("saves neither its place nor its size while it is there", async () => {
    const page = await closedIn("full");
    await click(page);
    vi.useFakeTimers();
    schedulePersistWindowState();
    await persistWindowState();
    await vi.advanceTimersByTimeAsync(1000);
    vi.useRealTimers();
    expect(saved()).toMatchObject({ windowCenterX: 750, windowCenterY: 450, uiMode: "full" });
    expect(saved().lastFullSize).toBeUndefined();
  });

  it("comes in the user's interface size", async () => {
    const page = await closedIn("compact", { uiZoom: 125 });
    noteFrame("compact", 1.25);
    await click(page);
    expect(rust.answers[0]).toEqual({ kind: "place", width: 400, height: 600, minWidth: 400, minHeight: 575 });
  });

  it("leaves a window with something unfinished as it is", async () => {
    const page = await closedIn("full", {}, () => true);
    await news(1, "asked");
    await waitFor(() => expect(rust.answers).toEqual([{ kind: "asIs" }]));
    expect(page.current.currentMode).toBe("full");
    expect(framedUiMode()).toBe("full");
  });

  // The page took too long, or the user opened the window from the menu meanwhile.
  it.each(["place", "show"])("goes back when it is too late to %s", async (step) => {
    const page = await closedIn("full");
    const answer = rust.answer;
    rust.answer = (turn, said) => {
      if ((said as BesideAnswer).kind !== step) return answer(turn, said);
      return rust.leave() && false;
    };
    await news(1, "asked");
    await waitFor(() => expect(page.current.currentMode).toBe("full"));
    await waitFor(() => expect(rust.answers[rust.answers.length - 1]).toMatchObject({ kind: step }));
    await waitFor(() => expect(framedUiMode()).toBe("full"));
    expect(frame).toEqual(OWN.full);
  });

  it("is an ordinary compact window once the user has moved it, and the next launch opens what it did", async () => {
    const page = await closedIn("full");
    await click(page);
    holds({ ...BESIDE, x: 900, y: 300 });
    await news(1, "kept");
    expect(page.current.currentMode).toBe("compact");
    await waitFor(() => expect(saved()).toMatchObject({ windowCenterX: 1060, windowCenterY: 540 }));
    expect(saved().uiMode).toBe("full");
    expect(saved().lastFullSize, "compact's size is no full size").toBeUndefined();

    // From here it closes and opens as any other.
    await news(1, "over");
    expect(page.current.currentMode).toBe("compact");
  });

  it("opens the full window at its own place, as the errand a link is", async () => {
    const page = await closedIn("compact");
    await click(page);
    await act(() => page.current.switchUIMode("full", { errand: true }));
    expect(page.current).toMatchObject({ currentMode: "full", onErrand: true });
    expect(saved().uiMode).toBe("compact");
    // Around compact's own centre (200, 740), pushed onto the screen, and not in the corner of the icon.
    expect(frame.x).toBeLessThan(BESIDE.x / 2);

    await act(() => page.current.switchUIMode("compact"));
    expect(frame).toEqual(OWN.compact);
  });

  it("leads a user of the full window back to that very window", async () => {
    const page = await closedIn("full");
    await click(page);
    setSizeMock.mockClear();
    await act(() => page.current.switchUIMode("full", { errand: true }));
    expect(page.current).toMatchObject({ currentMode: "full", onErrand: false });
    expect(frame).toEqual(OWN.full);
    expect(setSizeMock, "it has its size already").not.toHaveBeenCalled();
    expect(framedUiMode()).toBe("full");
  });

  it("keeps an errand it was opened over", async () => {
    const page = await closedIn("full", { uiMode: "compact" });
    act(() => page.current.openIn("full", true));
    await click(page);
    expect(page.current.onErrand).toBe(false);
    await close();
    await waitFor(() => expect(page.current).toMatchObject({ currentMode: "full", onErrand: true }));
  });

  // 1080p at 150 %: a floor above that height could never be made to fit again.
  it("gives a full window no larger floor than its screen has room for", async () => {
    availableMonitorsMock.mockResolvedValue([
      {
        position: { x: 0, y: 0 },
        size: { width: 1920, height: 1080 },
        workArea: { position: { x: 0, y: 0 }, size: { width: 1920, height: 1008 } },
      },
    ]);
    scaleFactorMock.mockResolvedValue(1.5);
    const page = await closedIn("full", { uiZoom: 125 });
    noteFrame("full", 1.25);
    await click(page);
    setMinSizeMock.mockClear();

    await close();
    await waitFor(() => expect(setMinSizeMock.mock.lastCall?.[0]).toMatchObject({ width: 1000, height: 672 }));
  });

  it("fits the window it goes back to when the interface size was changed meanwhile", async () => {
    const page = await closedIn("full");
    holds({ ...OWN.full, width: 900, height: 620 });
    await click(page);
    await act(() => page.current.applyUiZoom(125));
    expect(frame).toMatchObject({ width: 400, height: 600 });

    await close();
    // 800×560 is the least a full window takes, and 1000×700 at 125 %.
    await waitFor(() => expect(frame).toMatchObject({ width: 1000, height: 700 }));
    await waitFor(() => expect(setMinSizeMock.mock.lastCall?.[0]).toMatchObject({ width: 1000, height: 700 }));
  });
});
