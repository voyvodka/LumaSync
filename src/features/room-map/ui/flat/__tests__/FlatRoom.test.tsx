import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { __resetPreferencesForTests, __setPreferenceForTests } from "@/features/persistence/preferences";
import type { AboveFrame } from "@/features/room-view/ui/aboveView";
import type { CardTarget } from "@/features/room-view/ui/RoomView3D";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { aboveMarks } from "../../../model/aboveMarks";
import { ROOM_MAP_FIT_INSETS } from "../../dock/dockGeometry";
import { handOn, layFlat, picture } from "../../__tests__/flatHand";
import { FlatRoom, type FlatRoomProps } from "../FlatRoom";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string, values?: object) => (values ? `${key} ${JSON.stringify(values)}` : key) }) }));
const pictures = vi.hoisted(() => ({ drawn: 0 }));
vi.mock("../FlatPicture", async () => {
  const { memo } = await import("react");
  return {
    FlatPicture: memo(() => {
      pictures.drawn += 1;
      return null;
    }),
  };
});

const SOFA = { id: "sofa", type: "sofa" as const, x: 1, y: 2, width: 1, height: 1 };
const CORNERS = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 4 }, { x: 0, y: 4 }];
let config: RoomMapConfig;
let frame: AboveFrame | null;
const hand = handOn(() => config);
layFlat();
beforeEach(() => {
  config = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, furniture: [SOFA] };
  frame = null;
  pictures.drawn = 0;
});

/** A point of the plan on the picture, in its own pixels. */
const middleOnScreen = ({ x, y }: { x: number; y: number }) => ({ x: frame!.x + x * frame!.pxPerMetre, y: frame!.y + y * frame!.pxPerMetre });

function open(over: Partial<FlatRoomProps> = {}) {
  const models = new Map();
  const props: FlatRoomProps = {
    config,
    corners: CORNERS,
    models,
    hold: null,
    marks: aboveMarks(config, { models, overhead: new Set(["hue-1"]) as never, screen: null }),
    zones: null,
    nameOf: (id) => id,
    lost: new Set(),
    label: "room",
    selectedId: null,
    group: null,
    shaped: null,
    gridStep: 0,
    insets: ROOM_MAP_FIT_INSETS,
    panning: false,
    canCarry: () => true,
    onPick: vi.fn<FlatRoomProps["onPick"]>(),
    onChoose: vi.fn<FlatRoomProps["onChoose"]>(),
    onPickZone: vi.fn<FlatRoomProps["onPickZone"]>(),
    onHover: vi.fn<FlatRoomProps["onHover"]>(),
    onMenu: vi.fn<FlatRoomProps["onMenu"]>(),
    onMovePiece: vi.fn<FlatRoomProps["onMovePiece"]>(),
    onMoveGroup: vi.fn<FlatRoomProps["onMoveGroup"]>(),
    onBox: vi.fn<FlatRoomProps["onBox"]>(),
    onSpot: vi.fn<FlatRoomProps["onSpot"]>(),
    dropRef: createRef<CardTarget>() as FlatRoomProps["dropRef"],
    children: (now) => {
      frame = now;
      return null;
    },
    ...over,
  };
  const view = render(<FlatRoom {...props} />);
  return { props, ...view, update: (more: Partial<FlatRoomProps>) => view.rerender(<FlatRoom {...props} {...more} />) };
}

describe("FlatRoom — a press", () => {
  it("picks as it is let go, and lets go on bare floor", () => {
    const { props } = open();
    fireEvent.pointerDown(picture(), { ...hand.at(1.5, 2.5), button: 0 });
    expect(props.onPick).not.toHaveBeenCalled();
    fireEvent.pointerUp(picture(), { ...hand.at(1.5, 2.5), button: 0 });
    expect(props.onPick).toHaveBeenLastCalledWith("furniture-sofa", false);
    hand.press(4, 1);
    expect(props.onPick).toHaveBeenLastCalledWith(null, false);
  });

  it("is still a press with a hand's wobble in it", () => {
    const { props } = open();
    const { clientX, clientY } = hand.at(1.5, 2.5);
    fireEvent.pointerDown(picture(), { clientX, clientY });
    fireEvent.pointerMove(picture(), { clientX: clientX + 2, clientY });
    fireEvent.pointerUp(picture(), { clientX: clientX + 2, clientY });
    expect(props.onPick).toHaveBeenCalledWith("furniture-sofa", false);
    expect(props.onMovePiece).not.toHaveBeenCalled();
  });

  it("does nothing once the system takes the pointer away", () => {
    const { props } = open();
    hand.drag([1.5, 2.5], [2.5, 2.5], { up: false });
    expect(frame!.held).not.toBeNull();
    fireEvent.pointerCancel(picture());
    expect(frame!.held).toBeNull();
    fireEvent.pointerUp(picture(), hand.at(2.5, 2.5));
    expect(props.onMovePiece).not.toHaveBeenCalled();
  });
});

describe("FlatRoom — a drag", () => {
  it("picks the piece as it goes and lands it where it was let go, from the room's middle", () => {
    const { props } = open();
    hand.drag([1.5, 2.5], [2.5, 3], { up: false });
    expect(props.onPick).toHaveBeenCalledWith("furniture-sofa");
    expect(frame!.held).toMatchObject({ ids: ["furniture-sofa"], dx: expect.closeTo(1), dy: expect.closeTo(0.5) });
    fireEvent.pointerUp(picture(), { ...hand.at(2.5, 3), altKey: true });
    expect(props.onMovePiece).toHaveBeenCalledWith("furniture-sofa", expect.closeTo(0), expect.closeTo(1), 0, []);
    expect(frame!.held).toBeNull();
  });

  // A box begun by the wall carried the window off to another one.
  it("draws a box from the floor before a window until that is picked, and carries the window from there after", () => {
    config = { ...config, furniture: [], structures: [{ id: "w", kind: "window", x: 2, y: 0, width: 1.2, sillMeters: 0.9, heightMeters: 1.2 }] };
    const first = open();
    hand.drag([1.8, 0.13], [4.5, 3]);
    expect(first.props.onMovePiece).not.toHaveBeenCalled();
    expect(first.props.onPick).not.toHaveBeenCalled();
    expect(first.props.onBox).toHaveBeenCalledOnce();
    hand.press(1.8, 0.13);
    expect(first.props.onPick).toHaveBeenLastCalledWith("window-w", false);
    hand.drag([1.8, -0.05], [2.8, -0.05]);
    expect(first.props.onMovePiece).toHaveBeenLastCalledWith("window-w", expect.closeTo(0.5), expect.closeTo(-2), 0, []);
    first.unmount();
    const picked = open({ selectedId: "window-w" });
    hand.drag([1.8, 0.13], [2.8, 0.13]);
    expect(picked.props.onMovePiece).toHaveBeenLastCalledWith("window-w", expect.closeTo(0.5), expect.closeTo(-2), 0, []);
  });

  it("carries a picture along its wall, and round the corner onto the next", () => {
    config = { ...config, furniture: [], structures: [{ id: "p", kind: "picture", x: 2, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.5 }] };
    const { props } = open({ selectedId: "picture-p" });
    hand.drag([2, 0.05], [3, 0.6], { up: false });
    expect(frame!.held).toMatchObject({ ids: ["picture-p"], dx: expect.closeTo(1), dy: expect.closeTo(0), turn: 0 });
    fireEvent.pointerUp(picture(), { ...hand.at(3, 0.6), altKey: true });
    expect(props.onMovePiece).toHaveBeenLastCalledWith("picture-p", expect.closeTo(0.5), expect.closeTo(-2), 0, []);

    hand.drag([2, 0.05], [0.2, 2], { up: false });
    expect(frame!.held).toMatchObject({ dx: expect.closeTo(-2), dy: expect.closeTo(2) });
    expect(Math.abs(frame!.held!.turn!) % 180).toBe(90);
    fireEvent.pointerUp(picture(), { ...hand.at(0.2, 2), altKey: true });
    expect(props.onMovePiece).toHaveBeenLastCalledWith("picture-p", expect.closeTo(-2.5), expect.closeTo(0), 0, []);
  });

  it("puts it back on Escape and writes nothing", () => {
    const { props } = open();
    hand.drag([1.5, 2.5], [2.5, 3], { up: false });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(frame!.held).toBeNull();
    fireEvent.pointerUp(picture(), hand.at(2.5, 3));
    expect(props.onMovePiece).not.toHaveBeenCalled();
  });

  it("meets another piece and shows the line, and ⌥ goes past it", () => {
    config = { ...config, furniture: [SOFA, { ...SOFA, id: "chair", x: 3, y: 0.5 }] };
    open();
    hand.drag([1.5, 2.5], [3.46, 2.81], { up: false, altKey: false });
    expect(frame!.held!.dx).toBeCloseTo(2);
    expect(screen.getByTestId("flat-guides")).toBeInTheDocument();
    fireEvent.pointerMove(picture(), { ...hand.at(3.46, 2.81), altKey: true });
    expect(frame!.held!.dx).toBeCloseTo(1.96);
    expect(screen.queryByTestId("flat-guides")).toBeNull();
  });

  it("meets nothing with snapping to objects switched off", () => {
    __setPreferenceForTests("roomMapSnapToObjects", false);
    config = { ...config, furniture: [SOFA, { ...SOFA, id: "chair", x: 3, y: 0.5 }] };
    open();
    hand.drag([1.5, 2.5], [3.46, 2.81], { up: false, altKey: false });
    expect(frame!.held!.dx).toBeCloseTo(1.96);
    act(() => __resetPreferencesForTests());
  });

  it("holds on to what it met a little further than it takes to meet it", () => {
    config = { ...config, furniture: [SOFA, { ...SOFA, id: "chair", x: 3, y: 0.5 }] };
    open();
    hand.drag([1.5, 2.5], [3.46, 2.81], { up: false, altKey: false });
    // 8 cm off is past the 10 px it was caught within and inside the 14 px it is let go at.
    fireEvent.pointerMove(picture(), { ...hand.at(3.42, 2.81), altKey: false });
    expect(frame!.held!.dx).toBeCloseTo(2);
    fireEvent.pointerMove(picture(), { ...hand.at(3.38, 2.81), altKey: false });
    expect(frame!.held!.dx).toBeCloseTo(1.88);
  });

  it("takes a group no further than the first of it to meet a wall, and meets none of its own", () => {
    config = { ...config, furniture: [SOFA, { ...SOFA, id: "chair", x: 3.34, y: 0.5, width: 0.3 }] };
    open({ group: new Map([["furniture-sofa", true], ["furniture-chair", true]]) });
    hand.drag([1.5, 2.5], [2.8, 2.5], { up: false, altKey: false });
    // Beside where the chair stood, which goes along.
    expect(frame!.held!.dx).toBeCloseTo(1.3);
    fireEvent.pointerMove(picture(), { ...hand.at(3.4, 2.5), altKey: true });
    expect(frame!.held!.dx).toBeCloseTo(1.36);
  });

  it("leaves what may not go where it is", () => {
    const { props } = open({ canCarry: () => false });
    hand.drag([1.5, 2.5], [2.5, 3]);
    expect([props.onPick, props.onMovePiece, props.onBox].map((fn) => vi.mocked(fn).mock.calls.length)).toEqual([0, 0, 0]);
  });
});

describe("FlatRoom — the view", () => {
  const seen = () => [frame!.pxPerMetre, frame!.x, frame!.y];

  it("goes with the wheel button or a drag with Space held, and draws no piece again for it", () => {
    const { props, update } = open();
    const [scale, x, y] = seen();
    const drawn = pictures.drawn;
    hand.drag([1.5, 2.5], [2.5, 2.5], { button: 1, steps: 10 });
    expect(seen()).toEqual([scale, expect.closeTo(x! + scale!), y]);
    expect(pictures.drawn).toBe(drawn);
    update({ panning: true });
    hand.drag([1.5, 2.5], [0.5, 2.5]);
    expect(seen()).toEqual([scale, expect.closeTo(x!), y]);
    expect(props.onMovePiece).not.toHaveBeenCalled();
  });

  it("slides under two fingers, and closes in at the pointer on a pinch or a notch of a wheel", () => {
    open();
    const [scale, x, y] = seen();
    fireEvent.wheel(picture(), { deltaX: 12, deltaY: 7.5, deltaMode: 0 });
    expect(seen()).toEqual([scale, x! - 12, y! - 7.5]);
    const at = { x: 300, y: 200 };
    const under = (at.x - frame!.x) / frame!.pxPerMetre;
    const pinch = new WheelEvent("wheel", { deltaY: -20, bubbles: true, cancelable: true });
    for (const [key, value] of Object.entries({ ctrlKey: true, clientX: at.x, clientY: at.y })) Object.defineProperty(pinch, key, { value });
    // Taken here, or the window's own zoom took it.
    act(() => expect(picture().dispatchEvent(pinch)).toBe(false));
    expect(frame!.pxPerMetre).toBeGreaterThan(scale!);
    expect((at.x - frame!.x) / frame!.pxPerMetre).toBeCloseTo(under);
  });

  it("answers the corner's buttons and the arrows, and the whole room is as it opened", () => {
    const { update } = open({ command: { kind: "in", seq: 4 } });
    const first = seen();
    // The one standing as it opened was for the view before.
    update({ command: { kind: "in", seq: 5 } });
    expect(frame!.pxPerMetre).toBeCloseTo(first[0]! * 1.25);
    update({ command: { kind: "right", far: true, seq: 6 } });
    const near = seen();
    update({ command: { kind: "right", seq: 7 } });
    expect(frame!.x).toBeCloseTo(near[1]! - 32);
    update({ command: { kind: "reset", seq: 8 } });
    expect(seen()).toEqual(first);
  });

  it("shows a room of another size whole, and this one as it was seen when it is back", () => {
    const { update } = open();
    fireEvent.wheel(picture(), { deltaX: 40, deltaY: 7.5, deltaMode: 0 });
    const left = seen();
    update({ config: { ...config, dimensions: { ...config.dimensions, widthMeters: 9 } } });
    expect(frame!.pxPerMetre).not.toBe(left[0]);
    update({});
    expect(seen()).toEqual(left);
  });

  it("shows a template of its own size whole, and the room as it was seen only if that comes back", () => {
    const { rerender, props } = open();
    const show = (over: Partial<FlatRoomProps>) => rerender(<FlatRoom {...props} {...over} />);
    const whole = frame!.pxPerMetre;
    show({ command: { kind: "in", seq: 1 } });
    const close = frame!.pxPerMetre;
    expect(close).toBeGreaterThan(whole);
    const template = { ...config, furniture: [] };
    show({ command: { kind: "in", seq: 1 }, config: template, previewing: true });
    expect(frame!.pxPerMetre).toBeCloseTo(whole);
    show({ command: { kind: "in", seq: 1 } });
    expect(frame!.pxPerMetre).toBeCloseTo(close);
    show({ command: { kind: "in", seq: 1 }, config: template, previewing: true });
    show({ command: { kind: "in", seq: 1 }, config: { ...template } });
    expect(frame!.pxPerMetre).toBeCloseTo(whole);
  });

  it("is found as it was left by the next time it opens", () => {
    const { unmount } = open();
    fireEvent.wheel(picture(), { deltaX: 40, deltaY: 7.5, deltaMode: 0 });
    const left = seen();
    unmount();
    open();
    expect(seen()).toEqual(left);
  });
});

describe("FlatRoom — the lights from the keyboard", () => {
  beforeEach(() => {
    config = { ...config, hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0 }, { channelIndex: 1, x: 0.5, y: 0, z: 1 }] };
  });

  it("has a button for each, which says the overhead one and the one the bridge lost, and picks it", () => {
    const { props } = open({ lost: new Set(["hue-0"]), selectedId: "hue-1" });
    const [first, second] = screen.getAllByRole("button");
    expect(first!.getAttribute("aria-label")).toContain("roomMap:hueChannel.ghostLabel");
    expect([first!, second!].map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
    act(() => first!.click());
    expect(props.onChoose).toHaveBeenCalledWith("hue-0", false);
  });
});

// The keys went along points nobody could see, and Delete took out one of them.
describe("FlatRoom — the points of a strip the keys are on", () => {
  const bent = { stripId: "s1", startX: 1, startY: 1, endX: 3, endY: 3, corners: [{ x: 3, y: 1 }], ledCount: 60 };
  const squares = () => frame!.squares.map(({ x, y, picked, hollow }) => [x, y, picked, hollow]);

  it("shows them with the picked one marked, and none before one is", () => {
    config = { ...config, usbStrips: [bent] };
    const { update } = open({ selectedId: "usb-s1", shaped: { stripId: "s1", point: null } });
    expect(squares()).toEqual([]);
    update({ shaped: { stripId: "s1", point: 1 } });
    expect(squares()).toEqual([[1, 1, false, false], [3, 1, true, false], [3, 3, false, false]]);
    const first = frame!.squares;
    hand.drag([4, 3], [4.5, 3], { button: 1 });
    expect(frame!.squares).toBe(first);
    update({ shaped: null });
    expect(squares()).toEqual([]);
  });

  it("takes no press on one", () => {
    config = { ...config, usbStrips: [bent] };
    const { props } = open({ selectedId: "usb-s1", shaped: { stripId: "s1", point: 1 } });
    hand.drag([3, 1], [4, 2]);
    expect([props.onMovePiece, props.onPick, props.onBox].map((fn) => vi.mocked(fn).mock.calls.length)).toEqual([0, 0, 0]);
  });
});

describe("FlatRoom — a library card held over it", () => {
  it("answers where on the floor it is, and draws it there, refused where it cannot stand", () => {
    const { props } = open();
    const { clientX, clientY } = hand.at(3.5, 1);
    const target = props.dropRef.current!;
    const floor = target.floorAt(clientX, clientY)!;
    expect([floor.x, floor.z]).toEqual([expect.closeTo(1), expect.closeTo(-1)]);
    act(() => target.preview({ piece: { ...SOFA, id: "library-drop" }, model: null, valid: false }));
    expect(screen.getByTestId("flat-ghost")).toHaveAttribute("data-refused");
    act(() => target.settle());
    expect(screen.queryByTestId("flat-ghost")).toBeNull();
  });
});

describe("where what is picked stands, for its height stick", () => {
  it("is told as the picture is drawn, its floor and its ceiling one spot, and no more once it goes", () => {
    config = { ...config, hueChannels: [{ channelIndex: 1, channelId: 1, x: 0, y: 0, z: 0 }] };
    const { props, unmount } = open({ selectedId: "hue-1" });
    const at = middleOnScreen({ x: 2.5, y: 2 });
    expect(props.onSpot).toHaveBeenLastCalledWith(expect.objectContaining({ id: "hue-1", above: true, floorY: at.y, ceilingY: at.y }));
    unmount();
    expect(props.onSpot).toHaveBeenLastCalledWith(null);
  });
});
