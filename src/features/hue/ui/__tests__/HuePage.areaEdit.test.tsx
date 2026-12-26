// Making and changing an area on the page: what is shown, asked and said, by keyboard as by pointer.
// What each answer of the bridge comes to is in `state/__tests__/useHueAreaEditor.test.ts`.

import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HUE_IDENTIFY_SIGNAL_MS } from "@/shared/contracts/hue";
import type { HueAreaLight, HueAreaReadResult } from "@/shared/contracts/hueAreas";
import { isWorkUnfinished } from "@/shared/lib/unfinishedWork";
import { __resetSessionStateForTests } from "@/shared/lib/useSessionState";
import type * as areasApi from "@/features/hue/hueAreasApi";
import type { HueAreaRow, UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";

import type { HuePageProps } from "../HuePage";
import { hueState, pageOf, renderPage, runtime, shownByTestId } from "./hueFixture";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      const said = Object.values(values ?? {}).filter((value) => value !== undefined);
      return said.length > 0 ? `${key}(${said.join(",")})` : key;
    },
  }),
}));
vi.mock("@/features/mode/modeApi", () => ({}));
vi.mock("@/features/hue/ui/HueChannels", () => ({ HueChannels: () => <div data-testid="hue-channels" /> }));
vi.mock("@/features/persistence/shellStore", () => ({ shellStore: { update: async () => ({}) } }));

const readMock = vi.fn<typeof areasApi.readHueArea>();
const createMock = vi.fn<typeof areasApi.createHueArea>();
const saveMock = vi.fn<typeof areasApi.saveHueArea>();
const deleteMock = vi.fn<typeof areasApi.deleteHueArea>();
const undoMock = vi.fn<typeof areasApi.undoHueAreaChange>();
vi.mock("@/features/hue/hueAreasApi", () => ({
  readHueArea: (...args: Parameters<typeof readMock>) => readMock(...args),
  createHueArea: (...args: Parameters<typeof createMock>) => createMock(...args),
  saveHueArea: (...args: Parameters<typeof saveMock>) => saveMock(...args),
  deleteHueArea: (...args: Parameters<typeof deleteMock>) => deleteMock(...args),
  undoHueAreaChange: (...args: Parameters<typeof undoMock>) => undoMock(...args),
}));

const light = (serviceId: string, patch: Partial<HueAreaLight> = {}): HueAreaLight => ({
  serviceId,
  lightId: `light-${serviceId}`,
  name: serviceId,
  archetype: null,
  roomId: "living",
  roomName: "Living room",
  inArea: false,
  canJoin: true,
  points: [{ x: 0, y: 0.9, z: 0 }],
  spot: "frontMiddle",
  placeFrom: "spread",
  suggested: true,
  ...patch,
});
const offer: HueAreaReadResult = {
  status: { code: "HUE_AREA_READ", message: "", details: null },
  area: null,
  lights: [light("Play", { placeFrom: "name", spot: "frontLeft" }), light("Lamp"), light("Bed", { roomId: "bed", roomName: "Bedroom", suggested: false })],
  rooms: [], suggestedName: "Living room",
  areaIds: [],
};
const edited: HueAreaReadResult = {
  ...offer,
  area: { id: "tv", name: "TV", kind: "screen", revision: "r1", streamer: "none", mayChange: true, channels: [] },
  lights: [light("Play", { inArea: true, placeFrom: "bridge", spot: "frontLeft" }), light("Lamp", { inArea: true, placeFrom: "room" }), light("Bed", { roomId: "bed", roomName: "Bedroom" })],
  areaIds: ["tv"],
};
const tv = { id: "tv", name: "TV", channelCount: 4, lightCount: 2, activeStreamer: false } as HueAreaRow;
const none = { areaGroups: [], selectedAreaId: null, selectedArea: null };
const one = { areaGroups: [{ roomName: "", areas: [tv] }], selectedAreaId: "tv", selectedArea: tv };

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "hue:areaEdit.name" });
const placeBox = (name: string) => button(new RegExp(`areaEdit\\.place\\(${name},`));

async function firstArea(overrides: Partial<UseHueOnboardingResult> = {}) {
  const view = renderPage(hueState({ ...none, ...overrides }));
  await waitFor(() => expect(field()).toHaveValue("Living room"));
  return view;
}
async function editing(overrides: Partial<UseHueOnboardingResult> = {}, props: Partial<HuePageProps> = {}) {
  readMock.mockResolvedValue(edited);
  const view = renderPage(hueState({ ...one, ...overrides }), props);
  fireEvent.click(button("hue:areaEdit.edit"));
  await waitFor(() => expect(field()).toHaveValue("TV"));
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetSessionStateForTests();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  readMock.mockResolvedValue(offer);
});

describe("a paired bridge without an area", () => {
  it("shows the area to be made: its name, its lights ticked, one amber button and nothing to cancel", async () => {
    await firstArea();
    expect(screen.getByRole("checkbox", { name: "Play" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Lamp" })).toBeChecked();
    expect(button("hue:areaEdit.create").className).toMatch(/primary/);
    expect(screen.queryByRole("button", { name: "hue:page.cancel" })).toBeNull();
    expect(screen.queryByRole("button", { name: "hue:areaEdit.remove" })).toBeNull();
    expect(screen.getByTestId("hue-state")).toHaveTextContent("hue:state.paired");
  });

  it("marks a place that is only a guess, until one is picked", async () => {
    await firstArea();
    expect(screen.getAllByText("hue:areaEdit.guess")).toHaveLength(1);
  });

  it("folds the lights of other rooms away, and names the room of each once they are shown", async () => {
    await firstArea();
    expect(screen.queryByRole("checkbox", { name: /Bed/ })).toBeNull();
    fireEvent.click(screen.getByTestId("hue-area-far"));
    expect(screen.getByRole("checkbox", { name: "Bed Bedroom" })).not.toBeChecked();
  });

  it("says what is missing and sends nothing without a name or a light", async () => {
    await firstArea();
    fireEvent.change(field(), { target: { value: " " } });
    expect(screen.getByTestId("hue-area-says")).toHaveTextContent("hue:areaEdit.needsName");
    expect(button("hue:areaEdit.create")).toBeDisabled();
    fireEvent.change(field(), { target: { value: "TV" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Play" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Lamp" }));
    expect(screen.getByTestId("hue-area-says")).toHaveTextContent("hue:areaEdit.needsLight");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(createMock).not.toHaveBeenCalled();
  });

  it("takes a name as long as the bridge does, counted in characters", async () => {
    await firstArea();
    fireEvent.change(field(), { target: { value: "𝄞".repeat(33) } });
    expect(field()).toHaveValue("𝄞".repeat(32));
  });

  it("says so where no light can join one", async () => {
    readMock.mockResolvedValue({ ...offer, lights: [], rooms: [], suggestedName: null });
    renderPage(hueState(none));
    expect(await screen.findByText("hue:areaEdit.noLights")).toBeInTheDocument();
    expect(button("hue:areaEdit.create")).toBeDisabled();
  });
});

describe("where a light stands", () => {
  it("blinks it, and takes the spot picked with the arrows and Enter", async () => {
    const identifyLights = vi.fn<UseHueOnboardingResult["identifyLights"]>(async () => ({ code: "HUE_IDENTIFY_OK", message: "", details: null }));
    await firstArea({ identifyLights });
    fireEvent.click(placeBox("Lamp"));
    const picker = screen.getByRole("dialog", { name: "hue:areaEdit.where(Lamp)" });
    expect(identifyLights).toHaveBeenCalledExactlyOnceWith(["light-Lamp"]);
    expect(await within(picker).findByText("hue:channelMap.identifying")).toBeInTheDocument();

    const spot = (name: string) => within(picker).getByRole("button", { name: `hue:areaEdit.spots.${name}` });
    expect(spot("frontMiddle")).toHaveFocus();
    expect(spot("frontMiddle")).toHaveAttribute("aria-pressed", "true");
    expect(spot("frontLeft")).toHaveAttribute("data-taken");
    fireEvent.keyDown(spot("frontMiddle"), { key: "ArrowRight" });
    // The edge of the room: no wrap into the row below.
    fireEvent.keyDown(spot("frontRight"), { key: "ArrowRight" });
    expect(spot("frontRight")).toHaveFocus();
    fireEvent.keyDown(spot("frontRight"), { key: "ArrowDown" });
    expect(spot("middleRight")).toHaveFocus();
    fireEvent.click(spot("middleRight"));

    await waitFor(() => expect(placeBox("Lamp")).toHaveTextContent("hue:areaEdit.spots.middleRight"));
    expect(placeBox("Lamp")).toHaveFocus();
    expect(screen.queryByText("hue:areaEdit.guess")).toBeNull();
  });

  it("offers another blink once the light has stopped", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const identifyLights = vi.fn<UseHueOnboardingResult["identifyLights"]>(async () => ({ code: "HUE_IDENTIFY_OK", message: "", details: null }));
    await firstArea({ identifyLights });
    fireEvent.click(placeBox("Lamp"));
    await act(async () => {});
    await act(async () => void vi.advanceTimersByTime(HUE_IDENTIFY_SIGNAL_MS));
    await act(async () => fireEvent.click(button("hue:channelMap.identify")));
    expect(identifyLights).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  // The box says "as in the room"; the bridge's spot is somewhere else.
  it("marks no spot for a light that stands as the room has it", async () => {
    await editing();
    fireEvent.click(placeBox("Lamp"));
    const pressed = () => screen.getAllByRole("button", { name: /areaEdit\.spots\./ }).filter((one) => one.getAttribute("aria-pressed") === "true");
    expect(pressed()).toEqual([]);
    expect(button("hue:areaEdit.spots.frontMiddle")).toHaveFocus();
    fireEvent.click(button("hue:areaEdit.spots.frontMiddle"));
    await waitFor(() => expect(placeBox("Lamp")).toHaveTextContent("hue:areaEdit.spots.frontMiddle"));
    fireEvent.click(placeBox("Lamp"));
    expect(pressed()).toEqual([button("hue:areaEdit.spots.frontMiddle")]);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(placeBox("Lamp")).toHaveFocus());
  });

  it("dots no spot for another light that stands as the room has it", async () => {
    await editing();
    fireEvent.click(placeBox("Play"));
    expect(await screen.findByText("hue:channelMap.identifying")).toBeInTheDocument();
    expect(button("hue:areaEdit.spots.frontMiddle")).not.toHaveAttribute("data-taken");
  });

  it("says why a light cannot blink, and still takes its place", async () => {
    await firstArea({ identifyLights: async () => ({ code: "HUE_IDENTIFY_BLOCKED_STREAMING", message: "", details: null }) });
    fireEvent.click(placeBox("Play"));
    expect(await screen.findByText("hue:areaEdit.blinkBlocked")).toBeInTheDocument();
    fireEvent.click(button("hue:areaEdit.spots.backLeft"));
    await waitFor(() => expect(placeBox("Play")).toHaveTextContent("hue:areaEdit.spots.backLeft"));
  });
});

describe("changing an area", () => {
  it("turns the row into fields, with the cursor in the name, and back on Escape", async () => {
    await editing();
    expect(field()).toHaveFocus();
    expect(screen.queryByTestId("hue-channels")).toBeNull();
    expect(placeBox("Lamp")).toHaveTextContent("hue:areaEdit.asInRoom");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(screen.getByTestId("hue-channels")).toBeInTheDocument();
    expect(button(/hue:page\.changeArea/)).toHaveFocus();
  });

  it("says that Hue pauses once lights come or go while it is on, and for as long as the save takes", async () => {
    const lit = runtime("Running", "HUE_STREAM_RUNNING");
    const view = await editing({ runtimeStatus: lit });
    fireEvent.change(field(), { target: { value: "Salon" } });
    expect(shownByTestId("hue-area-says")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Lamp" }));
    const says = () => expect(shownByTestId("hue-area-says")).toHaveTextContent("hue:areaEdit.pausesHue");
    says();

    let answer: (saved: Awaited<ReturnType<typeof saveMock>>) => void = () => {};
    saveMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await act(async () => fireEvent.click(button("hue:areaEdit.save")));
    // Hue is off the area, and the bridge is being asked: the page is still the lit one.
    const pausing = { ...one, runtimeStatus: runtime("Idle", "HUE_STREAM_STOPPED"), bridgeUnreachable: true };
    view.rerender(pageOf(hueState(pausing)));
    says();
    expect(field()).toBeInTheDocument();
    expect(screen.getByTestId("hue-state")).toHaveTextContent("lights:state.connecting");

    view.rerender(pageOf(hueState({ ...one, runtimeStatus: lit })));
    const status = { code: "HUE_AREA_SAVED", message: "", details: null } as const;
    await act(async () => answer({ status, area: edited.area, areas: null, notSaved: [], undo: null, replacedAreaId: null }));
    expect(screen.getByTestId("hue-area-says")).toHaveTextContent("hue:areaEdit.done.edit(TV,");
    expect(screen.getByTestId("hue-state")).toHaveTextContent("lights:state.lit");
  });

  it("asks before a delete, starting on Cancel, and says what goes with it", async () => {
    readMock.mockResolvedValue(edited);
    await editing({ runtimeStatus: runtime("Running", "HUE_STREAM_RUNNING") });
    fireEvent.click(button("hue:areaEdit.remove"));
    const question = screen.getByTestId("hue-area-delete");
    expect(question).toHaveTextContent("hue:areaEdit.askDelete.title(TV)");
    expect(question).toHaveTextContent("hue:areaEdit.askDelete.lit");
    expect(question).not.toHaveTextContent("hue:areaEdit.askDelete.foreign");
    expect(within(question).getByRole("button", { name: "hue:page.cancel" })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(button("hue:areaEdit.remove")).toHaveFocus();
    fireEvent.click(button("hue:areaEdit.remove"));
    fireEvent.click(within(screen.getByTestId("hue-area-delete")).getByRole("button", { name: "hue:page.cancel" }));
    expect(button("hue:areaEdit.remove")).toHaveFocus();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("has one line for what was done, with the way back in it, and a code only behind a fault", async () => {
    await editing();
    const undo = { id: 1, of: "delete", areaId: "tv", areaName: "TV" } as const;
    const answer = { area: null, areas: null, notSaved: [], undo: null, replacedAreaId: null };
    deleteMock.mockResolvedValueOnce({ ...answer, status: { code: "HUE_AREA_REFUSED", message: "", details: null } });
    fireEvent.click(button("hue:areaEdit.remove"));
    await act(async () => fireEvent.click(screen.getByTestId("hue-area-delete-yes")));
    const line = screen.getByTestId("hue-area-says");
    expect(line).toHaveTextContent("hue:areaEdit.says.deleteRefused");
    expect(within(line).getByRole("button", { name: "hue:page.codeTip" })).toBeInTheDocument();

    deleteMock.mockResolvedValueOnce({ ...answer, undo, status: { code: "HUE_AREA_DELETED", message: "", details: null } });
    // The busy word stays long enough to be read.
    fireEvent.click(await screen.findByRole("button", { name: "hue:areaEdit.remove" }));
    await act(async () => fireEvent.click(screen.getByTestId("hue-area-delete-yes")));
    expect(screen.getByTestId("hue-area-undo")).toHaveTextContent("hue:areaEdit.done.delete(TV)");
    expect(within(screen.getByTestId("hue-area-undo")).getByRole("button", { name: "hue:areaEdit.undo" })).toBeEnabled();
    expect(shownByTestId("hue-area-says")).toBeNull();
  });
});

// A left click on the tray icon lays out compact over a page that holds nothing.
describe("what the page would lose", () => {
  /** Without the cursor in the name, which counts by itself. */
  const holdsDraft = () => {
    (document.activeElement as HTMLElement).blur();
    return isWorkUnfinished();
  };

  it("is an area being changed, until it is left", async () => {
    await editing();
    expect(holdsDraft()).toBe(true);
    fireEvent.click(button("hue:page.cancel"));
    expect(holdsDraft()).toBe(false);
  });

  it("is the first area once something in it was chosen, and not as the page offers it", async () => {
    const view = await firstArea();
    expect(holdsDraft()).toBe(false);
    fireEvent.click(screen.getByRole("checkbox", { name: "Lamp" }));
    expect(holdsDraft()).toBe(true);
    view.unmount();
    expect(isWorkUnfinished()).toBe(false);
  });

  it("is the answer to a change that is still to come", async () => {
    await editing();
    const undo = { id: 1, of: "delete", areaId: "tv", areaName: "TV" } as const;
    const answer = { area: null, areas: null, notSaved: [], undo: null, replacedAreaId: null };
    deleteMock.mockResolvedValueOnce({ ...answer, undo, status: { code: "HUE_AREA_DELETED", message: "", details: null } });
    fireEvent.click(button("hue:areaEdit.remove"));
    await act(async () => fireEvent.click(screen.getByTestId("hue-area-delete-yes")));
    expect(holdsDraft()).toBe(false);

    let settle: (undone: Awaited<ReturnType<typeof undoMock>>) => void = () => {};
    undoMock.mockReturnValue(new Promise((resolve) => (settle = resolve)));
    fireEvent.click(within(screen.getByTestId("hue-area-undo")).getByRole("button", { name: "hue:areaEdit.undo" }));
    expect(holdsDraft()).toBe(true);
    await act(async () => settle({ ...answer, status: { code: "HUE_AREA_UNDONE", message: "", details: null } }));
    expect(holdsDraft()).toBe(false);
  });
});

describe("several areas", () => {
  it("ends the list in a new one, which can be left again", async () => {
    renderPage(hueState(one));
    fireEvent.click(button(/hue:page\.changeArea/));
    fireEvent.click(screen.getByRole("option", { name: "hue:areaEdit.newArea" }));
    await waitFor(() => expect(field()).toHaveValue("Living room"));
    expect(readMock).toHaveBeenCalledWith(expect.anything(), null);
    fireEvent.click(button("hue:page.cancel"));
    expect(button(/hue:page\.changeArea/)).toHaveAccessibleName("hue:page.changeArea(TV · hue:areas.lights(2))");
  });

  it("shows the box in amber, with nothing to edit, while none is chosen", () => {
    renderPage(hueState({ ...one, selectedAreaId: null, selectedArea: null }));
    expect(button(/hue:page\.changeArea/).className).toMatch(/primary/);
    expect(screen.queryByRole("button", { name: "hue:areaEdit.edit" })).toBeNull();
    expect(readMock).not.toHaveBeenCalled();
  });
});
