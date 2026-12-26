import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ReadLightAreasArgs, ReadLightAreasResult } from "@/shared/contracts/lightAreas";
import type { AreaSession, OnScreenResult, OnScreenSession, OpenOnScreenPayload, SetOnScreenDelayPayload, SetOnScreenLookPayload } from "@/shared/contracts/onScreen";
import { mockCommands } from "@/test/mockCommands";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join()}` : key) }) }));
vi.mock("@tauri-apps/api/core", () => ({ Channel: class { onmessage = () => {}; } }));
const heard = vi.hoisted(() => new Map<string, (payload: unknown) => void>());
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (event: { payload: unknown }) => void) => {
    heard.set(event, (payload) => handler({ payload }));
    return Promise.resolve(() => heard.delete(event));
  },
}));
vi.mock("@/features/persistence/shellStore", () => ({ shellStore: { load: () => Promise.resolve({ lightingMode: { kind: "ambilight", ambilight: { brightness: 1, outputDelayMs: 80 } } }), onSaved: () => () => {} } }));

const AREA: AreaSession = {
  state: "open",
  show: "area",
  displayId: "tv",
  starting: false,
  content: { x: 0, y: 0.1, width: 1, height: 0.8 },
  areaId: "area-1",
  channelId: 3,
  picture: false,
  lamps: [
    { name: "Left", channelIds: [3] },
    { name: "Strip", channelIds: [4, 5] },
  ],
  lights: [3, 4, 5].map((channelId) => ({ channelId, lightKey: `${channelId}`, lightIds: [`${channelId}`], positionX: 0, positionY: 0, positionZ: null })),
};

let session: OnScreenSession;
const set = vi.fn<(look: SetOnScreenLookPayload) => string>();
const opened = vi.fn<(payload: OpenOnScreenPayload) => void>();
const said: string[] = [];
const result = (code: OnScreenResult["status"]["code"]): OnScreenResult => ({ session, status: { code, message: "", details: null } });

const invoke = mockCommands({
  get_on_screen: () => session,
  touch_on_screen: () => {
    said.push("touch");
    return null;
  },
  read_light_areas: ({ lights }: ReadLightAreasArgs): ReadLightAreasResult => ({
    areas: lights.map(({ channelId }) => {
      const own = { x: 0.5, y: 0.5, reach: 0.4, share: 0.3 };
      return { channelId, own, now: own, lookAt: null };
    }),
    aspect: 16 / 9,
    shareByHand: 0.8,
    status: { code: "LIGHT_AREAS_READ", message: "", details: null },
  }),
  set_on_screen_look: ({ payload }: { payload: SetOnScreenLookPayload }) => {
    said.push(payload.keep ? "keep" : "live");
    return { code: set(payload) as "ON_SCREEN_UPDATED", message: "", details: null };
  },
  set_on_screen_delay: ({ payload: { delayMs, keep } }: { payload: SetOnScreenDelayPayload }) => {
    said.push(`${keep ? "keep" : "live"} ${delayMs}`);
    return { code: "ON_SCREEN_UPDATED" as const, message: "", details: null };
  },
  set_on_screen_picture: () => result("ON_SCREEN_UPDATED"),
  open_on_screen: ({ payload }: { payload: OpenOnScreenPayload }) => {
    opened(payload);
    return result("ON_SCREEN_UPDATED");
  },
  close_on_screen: () => {
    said.push("close");
    return result("ON_SCREEN_CLOSED");
  },
  subscribe_on_screen_colors: () => ({ code: "ON_SCREEN_SUBSCRIBED" as const, message: "", details: null }),
});
vi.mock("@/shared/ipcApi", () => ({ invokeCommand: (...args: unknown[]) => (invoke as (...args: unknown[]) => unknown)(...args) }));

const veilAspect = vi.hoisted(() => vi.fn<(aspect: number) => void>());
vi.mock("../AreaVeil", () => ({
  AreaVeil: ({ aspect }: { aspect: number }) => {
    veilAspect(aspect);
    return <canvas />;
  },
}));

import { OnScreenApp } from "../OnScreenApp";

const kept = () => set.mock.calls.map(([look]) => look).filter(({ keep }) => keep);

const lastKept = () => kept()[kept().length - 1];

async function open() {
  render(<OnScreenApp />);
  const pad = await screen.findByTestId("look-pad");
  pad.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 500 }) as DOMRect;
  pad.setPointerCapture = () => {};
  return pad;
}

beforeEach(() => {
  sessionStorage.clear();
  session = AREA;
  set.mockReset().mockReturnValue("ON_SCREEN_UPDATED");
  opened.mockReset();
  said.length = 0;
});

describe("a lamp set on the real screen", () => {
  it("lies on the film inside its black bars, with the other lamps by name and nothing else of them", async () => {
    const pad = await open();
    expect(pad.parentElement!.style).toMatchObject({ top: "10%", height: "80%", width: "100%" });
    expect(screen.getByRole("button", { name: "Left" })).toHaveAttribute("aria-pressed", "true");
    expect(pad.querySelectorAll("canvas")).toHaveLength(1);
    // The film is wider than the screen, and the width of a lamp is as far up and down on the glass.
    expect(veilAspect.mock.lastCall![0]).toBeCloseTo(16 / 9 / 0.8);
    expect(screen.getAllByTestId(/^lamp-dot-/).every((dot) => screen.getByTestId("on-screen-bar").contains(dot))).toBe(true);
  });

  it("follows a drag of its ring from where it was taken hold of, and is saved once, let go", async () => {
    const pad = await open();
    // On the ring and not in its middle: it does not jump.
    fireEvent.pointerDown(pad, { button: 0, pointerId: 1, clientX: 510, clientY: 250 });
    expect(set).not.toHaveBeenCalled();
    for (const clientX of [520, 600, 710]) fireEvent.pointerMove(pad, { pointerId: 1, clientX, clientY: 250 });
    await waitFor(() => expect(set).toHaveBeenCalled());
    fireEvent.pointerUp(pad, { pointerId: 1 });
    await waitFor(() => expect(kept()).toHaveLength(1));
    expect(kept()[0]).toEqual({ channelIds: [3], lookAt: { dx: 0.2, dy: 0 }, keep: true });
    expect(said.filter((one) => one === "live").length).toBeLessThan(3);
  });

  it("comes to a press beside it, and is as wide as its handle is dragged", async () => {
    const pad = await open();
    fireEvent.pointerDown(pad, { button: 0, pointerId: 1, clientX: 250, clientY: 125 });
    fireEvent.pointerUp(pad, { pointerId: 1 });
    await waitFor(() => expect(lastKept()?.lookAt).toEqual({ dx: -0.25, dy: -0.25 }));
    const handle = screen.getByTestId("look-width");
    handle.setPointerCapture = () => {};
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 450, clientY: 125 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 550, clientY: 125 });
    fireEvent.pointerUp(handle, { pointerId: 1 });
    await waitFor(() => expect(lastKept()?.lookAt).toEqual({ dx: -0.25, dy: -0.25, reach: 0.6 }));
  });

  it("is set by keys alone: arrows, + and -, Tab for the next lamp, Escape", async () => {
    await open();
    const user = userEvent.setup();
    expect(screen.getByRole("button", { name: "Left" })).toHaveFocus();
    await user.keyboard("{ArrowUp}{ArrowUp}{ArrowRight}");
    // Not let go by the clock yet: the next lamp takes over, and this one is saved for it.
    await user.tab();
    expect(opened).toHaveBeenCalledWith({ show: "area", areaId: "area-1", channelId: 4, lamps: AREA.lamps, lights: AREA.lights });
    await waitFor(() => expect(kept()).toEqual([{ channelIds: [3], lookAt: { dx: 0.01, dy: -0.02 }, keep: true }]));

    await user.keyboard("+");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(said).toContain("close"));
    expect(lastKept()).toEqual({ channelIds: [4, 5], lookAt: { dx: 0, dy: 0, reach: 0.44 }, keep: true });
    expect(said.lastIndexOf("keep")).toBeLessThan(said.indexOf("close"));
    expect(said).toContain("touch");
  });

  it("goes on with a lamp pressed in the app's window, and a focus the window gives back picks none", async () => {
    await open();
    const user = userEvent.setup();
    const [left, strip] = [screen.getByRole("button", { name: "Left" }), screen.getByRole("button", { name: "Strip" })];
    await user.keyboard("{ArrowUp}");
    act(() => heard.get("on-screen://session")!({ ...AREA, channelId: 4 }));
    expect(strip).toHaveAttribute("aria-pressed", "true");
    expect(strip).toHaveFocus();
    // What a key had set of the lamp before is still its own.
    await waitFor(() => expect(kept()).toEqual([{ channelIds: [3], lookAt: { dx: 0, dy: -0.01 }, keep: true }]));

    act(() => left.focus());
    expect(opened).not.toHaveBeenCalled();
    expect(strip).toHaveAttribute("aria-pressed", "true");
  });

  it("says what the bright part is until one was moved, at every opening, and not for one only made wider", async () => {
    const said = () => screen.queryByTestId("on-screen-explains");
    let pad = await open();
    expect(screen.getByRole("toolbar")).toHaveAccessibleDescription("hue:look.explain");
    const user = userEvent.setup();
    await user.keyboard("+");
    expect(said()).not.toBeNull();
    cleanup();
    pad = await open();
    expect(said()).not.toBeNull();

    fireEvent.pointerDown(pad, { button: 0, pointerId: 1, clientX: 510, clientY: 250 });
    expect(said()).not.toBeNull();
    fireEvent.pointerMove(pad, { pointerId: 1, clientX: 600, clientY: 250 });
    expect(said()).toBeNull();
    expect(screen.getByRole("toolbar")).not.toHaveAttribute("aria-describedby");
    fireEvent.pointerUp(pad, { pointerId: 1 });
    cleanup();
    await open();
    expect(said()).toBeNull();
  });

  it("goes back to where it looks by itself", async () => {
    const pad = await open();
    const reset = screen.getByTestId("on-screen-reset");
    expect(reset).toBeDisabled();
    fireEvent.pointerDown(pad, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(pad, { pointerId: 1 });
    fireEvent.click(reset);
    await waitFor(() => expect(lastKept()).toEqual({ channelIds: [3], lookAt: null, keep: true }));
    expect(reset).toBeDisabled();
  });

  it("says so when it could not be saved, and shows the lamp where it was", async () => {
    set.mockReturnValue("ON_SCREEN_SAVE_FAILED");
    const pad = await open();
    fireEvent.pointerDown(pad, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(pad, { pointerId: 1 });
    expect(await screen.findByRole("alert")).toHaveTextContent("hue:look.saveFailed");
    expect(screen.getByTestId("on-screen-reset")).toBeDisabled();
  });

  it("is gone with its session", async () => {
    await open();
    act(() => heard.get("on-screen://session")!({ state: "closed", endedBy: "untouched" }));
    expect(screen.queryByTestId("look-pad")).toBeNull();
    expect(screen.queryByTestId("on-screen-bar")).toBeNull();
  });
});

it("has the delay's own slider and how long a flash takes, and saves what was set before it closes", async () => {
  session = { state: "open", show: "delay", displayId: "tv", starting: false, content: AREA.content };
  render(<OnScreenApp />);
  expect(await screen.findByTestId("on-screen-delay")).toHaveTextContent("lights:delay.measuring");
  expect(screen.queryByTestId("look-pad")).toBeNull();
  act(() => heard.get("on-screen://delay")!({ samplesMs: [], medianMs: 0, dropped: 2 }));
  expect(screen.getByTestId("on-screen-delay")).toHaveTextContent("lights:delay.unseen");
  act(() => heard.get("on-screen://delay")!({ samplesMs: [82, 84], medianMs: 83.4, dropped: 2 }));
  expect(screen.getByTestId("on-screen-delay")).toHaveTextContent("83");
  const slider = screen.getByTestId("on-screen-delay-slider");
  expect(slider).toHaveValue("80");
  fireEvent.change(slider, { target: { value: "120" } });
  fireEvent.change(slider, { target: { value: "150" } });
  await waitFor(() => expect(said).toContain("live 150"));
  await userEvent.setup().click(screen.getByTestId("on-screen-done"));
  await waitFor(() => expect(said).toContain("close"));
  expect(said.filter((one) => one !== "touch")).toEqual(["live 150", "keep 150", "close"]);
});
