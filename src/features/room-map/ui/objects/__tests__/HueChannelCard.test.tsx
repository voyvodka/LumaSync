// The height is stored in Hue's [-1, 1] and shown in metres; both the slider and the typed number
// are metres, and `aria-valuetext` names where in the room that is.
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { HueChannelPlacement, HueZone, RoomMapConfig } from "@/shared/contracts/roomMap";

import { inLamps } from "../../../model/hueLamps";
import type { Blink } from "../../view/hueBlink";
import { type CardSource, fetchHueCards } from "../../dock/DockCard";
import { cardActions, dragHeight, field, openMore, renderCard, ROOM, type } from "../../dock/__tests__/renderCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

beforeEach(() => {
  cleanup();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

const CHANNEL: HueChannelPlacement = { channelIndex: 0, channelId: 0, x: 0, y: 0, z: 0, zOrigin: "user" };
const ZONE: HueZone = {
  id: "a",
  name: "Sofa",
  entertainmentAreaId: "area-1",
  centerX: 0,
  centerY: 0,
  centerZ: 0,
  scaleX: 0.5,
  scaleY: 0.5,
  scaleZ: 0.5,
  channelIndices: [],
  borderColor: "var(--lm-zone-1)",
};
/** Metres in a 2.5 m room as the cube holds them. */
const cube = (metres: number) => (metres / 2.5) * 2 - 1;

function show(over: Partial<HueChannelPlacement> = {}, { config, ...source }: Partial<Omit<CardSource, "config">> & { config?: Partial<RoomMapConfig> } = {}) {
  const channel = { ...CHANNEL, ...over };
  return renderCard({ kind: "hueChannel", channel }, { config: { ...ROOM, hueChannels: [channel], zones: [...(source.zones ?? [])], ...config }, channels: [channel], ...source });
}
const slider = () => screen.getByRole("slider");
const pick = (label: string, option: string) => {
  fireEvent.click(screen.getByRole("button", { name: (name) => name.startsWith(`${label}: `) }));
  fireEvent.click(screen.getByRole("option", { name: option }));
  act(() => {
    vi.advanceTimersByTime(200);
  });
};
/** A field takes one step a frame. */
const frame = () => act(async () => void (await vi.advanceTimersByTimeAsync(20)));
const drag = async (input: HTMLInputElement, by: number, release = true) => {
  const box = input.closest("label")!;
  fireEvent.pointerDown(box, { button: 0, clientX: 100, pointerId: 1 });
  fireEvent.pointerMove(box, { clientX: 100 + by / 2, pointerId: 1 });
  fireEvent.pointerMove(box, { clientX: 100 + by, pointerId: 1 });
  await frame();
  if (release) fireEvent.pointerUp(box, { pointerId: 1 });
  return box;
};
const held = () => ({ ...cardActions(), onPreviewHueChannel: vi.fn<(index: number, next: HueChannelPlacement | null) => boolean>(() => true) });

beforeAll(async () => void (await fetchHueCards()));

describe("HueChannelCard — height", () => {
  it("is announced in metres with the part of the room it is in, never as the stored value", () => {
    show();
    expect(slider()).toHaveAttribute("aria-valuetext", 'roomMap:inspector.hueHeightValueText {"metres":"1.25","label":"roomMap:inspector.hueHeightEye"}');
    cleanup();
    show({ z: -1 });
    expect(slider().getAttribute("aria-valuetext")).toContain("hueHeightFloor");
    cleanup();
    show({ z: 1 });
    expect(slider().getAttribute("aria-valuetext")).toContain("hueHeightCeiling");
  });

  // The room draws it, and the stream samples it, at the screen's height until its own is known.
  it("is the screen's while its own is not known, and moving it across the floor makes up none", async () => {
    const tvAnchor = { x: 1.5, y: 0, width: 1.2, height: 0.1, mountHeightMeters: 0.8 };
    const actions = held();
    show({ zOrigin: null }, { config: { tvAnchor }, actions });
    expect(slider()).toHaveAttribute("aria-valuenow", "0.8");
    openMore();
    await drag(field("roomMap:inspector.xLabel"), 40);
    expect(actions.onPreviewHueChannel.mock.calls[0]![1]).toMatchObject({ z: 0, zOrigin: null });
    expect(actions.onHueChannelHeightChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(dragHeight([1.25]), { pointerId: 1 });
    expect(actions.onHueChannelHeightChange).toHaveBeenCalledExactlyOnceWith(0, expect.closeTo(0, 6));
  });

  it("is saved in the cube, from the slider and from the typed number", () => {
    const { actions } = show();
    dragHeight([2]);
    expect(actions.onHueChannelHeightChange.mock.lastCall).toEqual([0, expect.closeTo(0.6, 6), false]);
    type(field("roomMap:inspector.heightLabel"), "0.5");
    expect(actions.onHueChannelHeightChange.mock.lastCall).toEqual([0, expect.closeTo(-0.6, 6), false]);
  });

  it("is held in the room while its number is dragged across, and saved once when let go", async () => {
    const actions = held();
    show({}, { actions });
    // Four pixels a step: ten steps of 5 cm up from 1.25 m.
    const box = await drag(field("roomMap:inspector.heightLabel"), 40, false);
    expect(actions.onPreviewHueChannel).toHaveBeenLastCalledWith(0, expect.objectContaining({ z: expect.closeTo(cube(1.75), 6) }));
    expect(actions.onHueChannelHeightChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(box, { pointerId: 1 });
    expect(actions.onHueChannelHeightChange).toHaveBeenCalledExactlyOnceWith(0, expect.closeTo(cube(1.75), 6));
  });

  it("is off on a locked light", () => {
    show({ locked: true });
    expect(slider()).toHaveAttribute("aria-disabled", "true");
    expect(field("roomMap:inspector.heightLabel")).toBeDisabled();
  });

  it("is limited to what the light's zone lets it reach, and says why", () => {
    show({ zoneId: "a", zoneRelativePosition: { x: 0, y: 0, z: 0 } }, { zones: [ZONE] });
    expect(slider()).toHaveAttribute("aria-valuemin", "0.63");
    expect(slider()).toHaveAttribute("aria-valuemax", "1.88");
    const limit = 'roomMap:inspector.hueHeightZoneLimit {"name":"Sofa","min":"0.63","max":"1.88"}';
    expect(slider()).toHaveAccessibleDescription(limit);
    expect(field("roomMap:inspector.heightLabel").closest(`[title='${limit}']`)).not.toBeNull();
    cleanup();
    show({ zoneId: "a", zoneRelativePosition: { x: 0, y: 0, z: 0 } }, { zones: [{ ...ZONE, scaleZ: 1 }] });
    expect(slider()).not.toHaveAccessibleDescription();
  });
});

describe("HueChannelCard — who it is", () => {
  it("shows the bridge's own id, not our ordinal, and keeps it as the state's tooltip", () => {
    show({ channelIndex: 2, channelId: 5 }, { hueBridgeStatus: "connected" });
    expect(screen.getByText("5")).toBeInTheDocument();
    expect(screen.getByText("roomMap:inspector.usbConnectedFallback").closest("[title]")).toHaveAttribute("title", "#5");
    cleanup();
    // Channel 0 is an id, not a missing one.
    show();
    expect(screen.getByText("0")).toBeInTheDocument();
  });

  it("says the placement is unmatched when it carries no bridge id", () => {
    show({ channelId: undefined });
    expect(screen.getByText("roomMap:inspector.hueChannelUnresolved")).toBeInTheDocument();
  });

  it("says how many bulbs it drives once the bridge has said", () => {
    show({}, { hueBridgeStatus: "connected", areaChannels: [{ channelId: 0, lightCount: 3 }] });
    expect(screen.getByText('roomMap:inspector.usbConnectedFallback · roomMap:view.lightCount {"count":3}')).toBeInTheDocument();
    cleanup();
    show({}, { hueBridgeStatus: "connected" });
    expect(screen.getByText("roomMap:inspector.usbConnectedFallback")).toBeInTheDocument();
  });

  it("says in a word that the bridge no longer reports it, the sentence as its tooltip", () => {
    show({}, { liveChannelIds: new Set([7]) });
    expect(screen.getByText("roomMap:inspector.hueGhostShort").closest("[title]")).toHaveAttribute("title", "roomMap:inspector.hueChannelGhostNote");
    cleanup();
    show({}, { liveChannelIds: new Set([0]) });
    expect(screen.queryByText("roomMap:inspector.hueGhostShort")).toBeNull();
  });

  it("edits the user's own name, with the bridge's name as the fallback", () => {
    const { actions } = show({ channelId: 5 });
    const name = screen.getByRole("textbox", { name: "roomMap:inspector.furnitureNameLabel" }) as HTMLInputElement;
    expect(name.value).toContain("roomMap:hueChannel.defaultLabel");
    type(name, "Floor lamp");
    expect(actions.onRename).toHaveBeenCalledWith("hue-0", "Floor lamp");
  });
});

describe("HueChannelCard — on the real screen", () => {
  const set = vi.fn<(channelId: number) => void>();
  const showLamp = (over = {}) => show({ channelId: 4 }, { liveChannelIds: new Set([4]), hueBridgeStatus: "connected", onSetOnScreen: set, ...over });
  const width = (px: Record<string, number>) => vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return px[this.textContent ?? ""] ?? px.row ?? 0;
  });
  afterEach(() => vi.restoreAllMocks());

  it("says beside its icon what it does where the row has room, and all of it to a screen reader", () => {
    showLamp();
    const button = screen.getByRole("button", { name: "hue:look.set: hue:look.setWhere" });
    expect(button).toHaveAttribute("title", "hue:look.setWhere");
    fireEvent.click(button);
    expect(set).toHaveBeenCalledWith(4);
  });

  it("is its icon alone where the word would push a value out of the row", () => {
    // The zone takes 136 px and a gap.
    width({ row: 136 + 8 + 100 + 37, "hue:look.set": 100 });
    showLamp();
    expect(screen.getByRole("button", { name: "hue:look.setWhere" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /hueZoneLabel/ })).toBeInTheDocument();
  });

  it("is not there where nothing can be set on the screen, nor for a lamp the bridge no longer reports", () => {
    const { unmount } = showLamp({ onSetOnScreen: null });
    expect(screen.queryByTitle("hue:look.setWhere")).toBeNull();
    unmount();
    showLamp({ liveChannelIds: new Set<number>() });
    expect(screen.queryByTitle("hue:look.setWhere")).toBeNull();
  });
});

describe("HueChannelCard — blink", () => {
  const blink = (over: Partial<Blink> = {}): Blink => ({ busy: false, blocked: null, failure: null, onPress: vi.fn<() => void>(), ...over });

  it("asks about the light's own bulbs and blinks them on a press", () => {
    const answer = blink();
    const blinkOf = vi.fn<CardSource["blinkOf"]>(() => answer);
    show({ channelId: 4 }, { areaChannels: [{ channelId: 4, lightCount: 1, lightIds: ["l-a"] }], liveChannelIds: new Set([4]), blinkOf });
    expect(blinkOf).toHaveBeenCalledWith({ id: "hue-0", lightIds: ["l-a"], ghost: false, unread: false });
    fireEvent.click(screen.getByTestId("dock-blink"));
    expect(answer.onPress).toHaveBeenCalledTimes(1);
  });

  it("says when the bridge's list has not been read, which is not the light's own fault", () => {
    const blinkOf = vi.fn<CardSource["blinkOf"]>(() => blink());
    show({ channelId: 4 }, { blinkOf });
    expect(blinkOf).toHaveBeenLastCalledWith({ id: "hue-0", lightIds: [], ghost: false, unread: true });
    cleanup();
    show({ channelId: null }, { blinkOf });
    expect(blinkOf).toHaveBeenLastCalledWith({ id: "hue-0", lightIds: [], ghost: false, unread: false });
  });

  it("does nothing while it is not to be had, its reason on hover, and says when a try failed", () => {
    const answer = blink({ blocked: "not paired", failure: "did not answer" });
    show({}, { blinkOf: () => answer });
    const button = screen.getByTestId("dock-blink");
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAttribute("title", "not paired");
    fireEvent.click(button);
    expect(answer.onPress).not.toHaveBeenCalled();
    expect(screen.getByText("roomMap:view.blinkFailed").closest("[title]")).toHaveAttribute("title", "did not answer");
  });
});

describe("HueChannelCard — position", () => {
  it("reads in metres on the plan, x from the left wall and y from the TV wall", () => {
    // Cube (0.5, 0.5): three quarters across a 5 m room, a quarter of the way back from the TV wall.
    show({ x: 0.5, y: 0.5 });
    openMore();
    expect(field("roomMap:inspector.xLabel").value).toBe("3.75");
    expect(field("roomMap:inspector.yLabel").value).toBe("1.00");
  });

  it("writes a typed metre back as a cube position, keeping the other axis", () => {
    const { actions } = show({ x: 0.5, y: 0.5 });
    openMore();
    type(field("roomMap:inspector.xLabel"), "1.25");
    expect(actions.onMoveObject.mock.lastCall).toEqual(["hue-0", expect.closeTo(-0.5, 6), expect.closeTo(0.5, 6), false]);
    type(field("roomMap:inspector.yLabel"), "4");
    expect(actions.onMoveObject.mock.lastCall![2]).toBeCloseTo(-1, 6);
  });

  it("keeps a typed position inside the room, and still while locked", () => {
    const { actions } = show();
    openMore();
    type(field("roomMap:inspector.xLabel"), "6");
    expect(actions.onMoveObject).not.toHaveBeenCalled();
    cleanup();
    show({ locked: true });
    openMore();
    expect(field("roomMap:inspector.xLabel")).toBeDisabled();
  });
});

describe("HueChannelCard — zone", () => {
  const picker = () => screen.getByRole("button", { name: /^roomMap:inspector\.hueZoneLabel: / });
  const zones = [ZONE, { ...ZONE, id: "b", name: "Desk" }];

  it("moves the light into a zone, or out of every zone, from its picker", () => {
    const { actions } = show({ zoneId: "a", zoneRelativePosition: { x: 0, y: 0, z: 0 } }, { zones });
    expect(picker().textContent).toContain("Sofa");
    pick("roomMap:inspector.hueZoneLabel", "Desk");
    expect(actions.onAssignChannelToZone).toHaveBeenLastCalledWith(0, "b");
    pick("roomMap:inspector.hueZoneLabel", "roomMap:hueZones.unassignedTitle");
    expect(actions.onAssignChannelToZone).toHaveBeenLastCalledWith(0, null);
  });

  it("reads a zone the area no longer has as no zone, rather than its raw id", () => {
    show({ zoneId: "gone" }, { zones });
    expect(picker().textContent).toContain("roomMap:hueZones.unassignedTitle");
    expect(picker().textContent).not.toContain("gone");
  });

  it("offers no picker to open with no zone to join, or while the light is locked", () => {
    show();
    expect(picker()).toBeDisabled();
    cleanup();
    show({ locked: true }, { zones });
    expect(picker()).toBeDisabled();
  });
});

describe("HueChannelCard — model and facing", () => {
  const facing = () => screen.queryByRole("spinbutton", { name: "roomMap:inspector.hueFacingLabel" }) as HTMLInputElement | null;

  // The user's light lights one way, at the wall it is turned to; the room must be told which way.
  it("offers a facing for a one-sided light, empty meaning its nearest wall", () => {
    const { actions } = show({}, { lampFamilies: new Map([[0, "playBar"]]) });
    openMore();
    expect(facing()!.value).toBe("");
    expect(Number(facing()!.placeholder)).toBeGreaterThanOrEqual(0);
    type(facing()!, "90");
    expect(actions.onUpdateHueChannel).toHaveBeenCalledWith(0, { facing: 90 }, undefined, false);
  });

  it("says a light that lights all round has no facing, unless its model is one-sided", () => {
    show({}, { lampFamilies: new Map([[0, "floorLamp"]]) });
    openMore();
    expect(facing()).toBeNull();
    expect(screen.getByText("roomMap:inspector.hueFacingAll")).toBeInTheDocument();
    cleanup();
    show({ fixture: "iris" }, { lampFamilies: new Map([[0, "floorLamp"]]) });
    openMore();
    expect(facing()).toBeEnabled();
  });

  // A tooltip reaches the pointer only; the ⓘ is a button the keys reach too.
  it("explains the model and the facing behind an ⓘ each, reached by the keys", () => {
    show({}, { lampFamilies: new Map([[0, "playBar"]]) });
    openMore();
    const tip = screen.getByRole("button", { name: 'common:hintFor {"label":"roomMap:inspector.modelLabel"}' });
    tip.focus();
    expect(tip).toHaveFocus();
    fireEvent.click(tip);
    expect(screen.getByRole("dialog", { name: /hintFor.*modelLabel/ })).toHaveTextContent("roomMap:inspector.hueModelInfo");
    expect(screen.getByRole("button", { name: 'common:hintFor {"label":"roomMap:inspector.hueFacingLabel"}' })).toBeInTheDocument();
  });
});

describe("HueChannelCard — hanging from the ceiling", () => {
  const pickModel = (option: string) => {
    openMore();
    fireEvent.click(screen.getByRole("button", { name: /^roomMap:inspector\.modelLabel: / }));
    fireEvent.click(within(screen.getByTestId("lamp-grid")).getByRole("button", { name: option }));
  };
  const hang = () => screen.queryByRole("button", { name: "roomMap:inspector.hueHang" });

  // Drawn on the ceiling but sampled where it stood: the stream had it at the floor.
  it("takes a light chosen as a ceiling light up to the ceiling, in the same step", () => {
    const { actions } = show({ z: -1 });
    pickModel("roomMap:view.family.ceiling");
    expect(actions.onUpdateHueChannel).toHaveBeenLastCalledWith(0, { fixture: "ceiling" }, 1);
  });

  it("hangs a pendant's shade below the ceiling, and leaves one already hung where it is", () => {
    const { actions } = show({ z: -1 });
    pickModel("roomMap:view.family.pendant");
    expect(actions.onUpdateHueChannel.mock.lastCall?.[2]).toBeCloseTo(cube(2.5 - 0.75));
    cleanup();
    const hung = show({ z: 0.2 });
    pickModel("roomMap:view.family.pendant");
    expect(hung.actions.onUpdateHueChannel).toHaveBeenLastCalledWith(0, { fixture: "pendant" }, undefined);
  });

  it("moves no light chosen as one that stands", () => {
    const { actions } = show({ z: -1 });
    pickModel("roomMap:view.family.floorLamp");
    expect(actions.onUpdateHueChannel).toHaveBeenLastCalledWith(0, { fixture: "floorLamp" }, undefined);
  });

  it("hangs a bulb from the button beside its height, which reads as on once it is there", () => {
    const { actions } = show({ z: -1 });
    fireEvent.click(hang()!);
    expect(actions.onHueChannelHeightChange).toHaveBeenCalledWith(0, 1);
    cleanup();
    show({ z: 1 });
    expect(hang()).toBeNull();
    expect(screen.getByText("· roomMap:inspector.hueHung")).toBeInTheDocument();
  });

  it("offers nothing for a floor lamp, or where the light's zone stops below the ceiling", () => {
    show({ z: -1, fixture: "floorLamp" });
    expect(hang()).toBeNull();
    cleanup();
    show({ zoneId: "a", zoneRelativePosition: { x: 0, y: 0, z: -1 } }, { zones: [ZONE] });
    expect(hang()).toBeNull();
  });
});

describe("HueChannelCard — standing on a piece", () => {
  const furniture = [{ id: "desk", type: "table" as const, x: 2, y: 1.5, width: 1, height: 1, label: "Bar", topMeters: 0.75 }];
  const seated = (z: number, over: Partial<HueChannelPlacement> = {}) => show({ z, ...over }, { config: { furniture } });
  const stand = () => screen.queryByRole("button", { name: 'roomMap:inspector.hueSeatOn {"name":"Bar"}' });

  it("stands a light on the piece under it, at the piece's top, and says when it is there", () => {
    const { actions } = seated(-1);
    fireEvent.click(stand()!);
    expect(actions.onHueChannelHeightChange).toHaveBeenCalledWith(0, cube(0.75));
    cleanup();
    seated(cube(0.8));
    expect(stand()).toBeNull();
    expect(screen.getByText("· Bar")).toBeInTheDocument();
  });

  it("puts a drag that ends near the piece's top on it", () => {
    const { actions } = seated(-1);
    dragHeight([0.78]);
    expect(actions.onHueChannelHeightChange).toHaveBeenLastCalledWith(0, cube(0.75), false);
  });

  it("keeps the ceiling for More, since a light over a piece is mostly a lamp's", () => {
    const { actions } = seated(-1);
    expect(screen.queryByText("roomMap:inspector.hueHang")).toBeNull();
    openMore();
    fireEvent.click(screen.getByText("roomMap:inspector.hueHang"));
    expect(actions.onHueChannelHeightChange).toHaveBeenLastCalledWith(0, 1);
  });

  it("offers no piece to stand a pendant or a ceiling light on", () => {
    seated(0, { fixture: "pendant" });
    expect(stand()).toBeNull();
  });
});

describe("HueChannelCard — a drag across its values", () => {
  it("shows the light at an inner wall while its number goes on past it, where it lands", async () => {
    const actions = held();
    // No floor right of 3 m along the TV wall, down to 2 m.
    const footprint = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 2 }, { x: 5, y: 2 }, { x: 5, y: 4 }, { x: 0, y: 4 }];
    show({ y: 0.5 }, { config: { footprint }, actions });
    openMore();
    const box = await drag(field("roomMap:inspector.xLabel"), 80, false);
    expect(actions.onPreviewHueChannel).toHaveBeenLastCalledWith(0, expect.objectContaining({ x: expect.closeTo(0.2, 5), y: expect.closeTo(0.5, 5) }));
    fireEvent.pointerUp(box, { pointerId: 1 });
    expect(actions.onMoveObject.mock.calls[0]![1]).toBeCloseTo(0.2, 5);
  });

  it("shows the light where X has put it while held, and moves it once, when let go", async () => {
    const actions = held();
    show({}, { actions });
    openMore();
    const box = await drag(field("roomMap:inspector.xLabel"), 40, false);
    // Ten steps of 5 cm from the middle of a 5 m room: 3 m, or 0.2 in Hue units.
    expect(actions.onPreviewHueChannel).toHaveBeenLastCalledWith(0, expect.objectContaining({ x: expect.closeTo(0.2, 5), y: 0 }));
    expect(actions.onMoveObject).not.toHaveBeenCalled();
    fireEvent.pointerUp(box, { pointerId: 1 });
    expect(actions.onMoveObject).toHaveBeenCalledTimes(1);
    expect(actions.onMoveObject.mock.calls[0]![1]).toBeCloseTo(0.2, 5);
  });

  it("holds the height slider the same way and writes it where it is let go", () => {
    const actions = held();
    show({}, { actions });
    dragHeight([1.6, 2]);
    expect(actions.onPreviewHueChannel).toHaveBeenLastCalledWith(0, expect.objectContaining({ z: expect.closeTo(0.6, 6), zOrigin: "user" }));
    expect(actions.onHueChannelHeightChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider(), { pointerId: 1 });
    expect(actions.onHueChannelHeightChange).toHaveBeenCalledTimes(1);
    expect(actions.onHueChannelHeightChange).toHaveBeenCalledWith(0, expect.closeTo(0.6, 6));
  });

  // Held like a drag, it was never let go: the number was shown and not saved.
  it("saves a typed height at once", () => {
    const actions = held();
    show({}, { actions });
    type(field("roomMap:inspector.heightLabel"), "2");
    expect(actions.onHueChannelHeightChange).toHaveBeenCalledWith(0, expect.closeTo(0.6, 6), false);
  });

  it("turns a light while its facing is dragged and saves the turn once, when let go", async () => {
    const actions = held();
    show({ facing: 0 }, { actions, lampFamilies: new Map([[0, "playBar"]]) });
    openMore();
    const box = await drag(field("roomMap:inspector.hueFacingLabel"), 40, false);
    const turned = actions.onPreviewHueChannel.mock.lastCall![1]!.facing;
    expect(turned).toBeGreaterThan(0);
    expect(actions.onUpdateHueChannel).not.toHaveBeenCalled();
    fireEvent.pointerUp(box, { pointerId: 1 });
    expect(actions.onUpdateHueChannel).toHaveBeenCalledTimes(1);
    expect(actions.onUpdateHueChannel).toHaveBeenCalledWith(0, { facing: turned });
  });

  // The selection moving on unmounts the card, and the field's release never comes.
  it("puts the light back when the card goes away mid-drag, saving nothing", async () => {
    const actions = held();
    const { unmount } = show({ facing: 0 }, { actions, lampFamilies: new Map([[0, "playBar"]]) });
    openMore();
    await drag(field("roomMap:inspector.hueFacingLabel"), 40, false);
    unmount();
    expect(actions.onPreviewHueChannel).toHaveBeenLastCalledWith(0, null);
    expect(actions.onUpdateHueChannel).not.toHaveBeenCalled();
  });

  it("writes each step where no room view can show it", () => {
    const { actions } = show();
    dragHeight([2]);
    expect(actions.onHueChannelHeightChange).toHaveBeenCalledTimes(1);
  });
});

describe("HueChannelCard — a lamp of several zones", () => {
  const lamp = (places: ReadonlyArray<readonly [number, number, number]>, over: Partial<HueChannelPlacement> = {}) => {
    const hueChannels = places.map(([x, y, z], i): HueChannelPlacement => ({ ...CHANNEL, ...over, channelIndex: i, channelId: i, lightKey: `lamp:${i}`, x, y, z }));
    const config = inLamps({ ...ROOM, hueChannels, zones: [] });
    return renderCard({ kind: "hueChannel", channel: config.hueChannels[0]! }, { config, channels: config.hueChannels });
  };

  it("is raised as far as its lowest and its highest zone can go", () => {
    lamp([[0.5, 0.5, -0.8], [0.5, 0.5, 0], [0.5, 0.5, 0.8]], { fixture: "signe" });
    expect(Number(slider().getAttribute("aria-valuemin"))).toBeCloseTo(1);
    expect(Number(slider().getAttribute("aria-valuemax"))).toBeCloseTo(1.5);
    expect(Number(slider().getAttribute("aria-valuenow"))).toBeCloseTo(1.25);
  });

  it("is turned by a number or a press where it lies along its zones, and faces a way where it stands on a spot", () => {
    const { actions } = lamp([[0, 0.2, 0], [0, 0, 0], [0, -0.2, 0]], { fixture: "tube" });
    openMore();
    const angle = field("roomMap:inspector.furnitureRotationLabel");
    expect(angle.value).toBe("90");
    type(angle, "120");
    expect(actions.onTurnHueLamp.mock.lastCall?.slice(0, 2)).toEqual([0, 120]);
    fireEvent.click(screen.getByRole("button", { name: /contextMenu\.rotate/ }));
    expect(actions.onRotate).toHaveBeenCalledOnce();
    cleanup();
    lamp([[0.5, 0.5, -0.8], [0.5, 0.5, 0.8]], { fixture: "signe" });
    openMore();
    expect(field("roomMap:inspector.hueFacingLabel")).toBeInTheDocument();
  });
});

describe("HueChannelCard — a lamp with part of it in a zone", () => {
  it("names the zone, and takes it out or wholly in", () => {
    const hueChannels = [0, 1].map((i): HueChannelPlacement => ({ ...CHANNEL, channelIndex: i, channelId: i, lightKey: `lamp:${i}`, ...(i ? { zoneId: "a", zoneRelativePosition: { x: 0, y: 0, z: 0 } } : {}) }));
    const config = inLamps({ ...ROOM, hueChannels, zones: [ZONE] });
    const { actions } = renderCard({ kind: "hueChannel", channel: config.hueChannels[0]! }, { config, zones: [ZONE], channels: config.hueChannels });
    expect(screen.getByRole("button", { name: /hueZoneLabel: .*zonePartly \{"zone":"Sofa"\}/ })).toBeInTheDocument();
    pick("roomMap:inspector.hueZoneLabel", "roomMap:hueZones.unassignedTitle");
    expect(actions.onAssignChannelToZone).toHaveBeenLastCalledWith(0, null);
    pick("roomMap:inspector.hueZoneLabel", "Sofa");
    expect(actions.onAssignChannelToZone).toHaveBeenLastCalledWith(0, "a");
  });
});

describe("HueChannelCard — a lamp whose zones were carried apart", () => {
  const show = (x: number, over: Partial<HueChannelPlacement> = {}) => {
    const hueChannels = [-0.5, -0.3, x].map((at, i): HueChannelPlacement => ({ ...CHANNEL, ...over, fixture: "tube", channelIndex: i, channelId: i, lightKey: `lamp:${i}`, x: at }));
    const config = inLamps({ ...ROOM, hueChannels, zones: [] });
    const { actions } = renderCard({ kind: "hueChannel", channel: config.hueChannels[0]! }, { config, channels: config.hueChannels });
    openMore();
    return { actions, verb: screen.queryByRole("button", { name: "roomMap:inspector.hueTogether" }) };
  };

  it("offers to bring them together, and only for such a one", () => {
    expect(show(-0.1).verb).toBeNull();
    cleanup();
    const { actions, verb } = show(0.9);
    fireEvent.click(verb!);
    expect(actions.onBringLampTogether).toHaveBeenCalledExactlyOnceWith(0, "tube");
    cleanup();
    expect(show(0.9, { locked: true }).verb).toBeDisabled();
  });
});
