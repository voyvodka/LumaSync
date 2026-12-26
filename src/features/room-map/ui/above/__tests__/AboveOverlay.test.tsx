// What is drawn over the room from straight above, and what stands round the picked piece.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { classifyFurniture } from "@/features/room-view/model/furnitureModel";
import type { AboveFrame } from "@/features/room-view/ui/aboveView";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, type HueZone, type RoomMapConfig, type RoomStructure } from "@/shared/contracts/roomMap";

import { aboveMarks, stripMark } from "../../../model/aboveMarks";
import { inLamps } from "../../../model/hueLamps";
import { resolveRoomFootprint } from "@/shared/contracts/roomMap";
import type { AboveFeed } from "../../../state/useAboveFrame";
import { AboveOverlay, type AboveOverlayProps } from "../AboveOverlay";
import { AbovePicked, type AbovePickedProps } from "../AbovePicked";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string, vars?: { name?: string }) => (vars?.name ? `${key} ${vars.name}` : key) }) }));

const SOFA: FurniturePlacement = { id: "sofa", type: "sofa", x: 2, y: 2, width: 1, height: 1 };
const lamp = (channelIndex: number, x: number, y: number, zoneId?: string) => ({ channelIndex, channelId: channelIndex, x, y, z: 0, zoneId });
const room = (over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, tvAnchor: undefined, furniture: [SOFA], ...over });
const FRAME: AboveFrame = { pxPerMetre: 100, x: 40, y: 30, held: null, strip: null, squares: [] };

let show: (frame: AboveFrame | null) => void;
const feed: AboveFeed = {
  report: () => {},
  follow: (tell) => {
    show = (frame) => act(() => tell(frame));
    tell(FRAME);
    return () => {};
  },
};

const onHold = vi.fn<AbovePickedProps["onHold"]>();
const onFurnitureChange = vi.fn<AbovePickedProps["onFurnitureChange"]>();
const onTvChange = vi.fn<AbovePickedProps["onTvChange"]>();
const onMove = vi.fn<AbovePickedProps["onMove"]>();

function draw(over: Partial<RoomMapConfig> = {}, { selected = null, ...more }: Partial<AboveOverlayProps> & { selected?: string | null } = {}) {
  const config = room(over);
  const models = classifyFurniture(config);
  const marks = aboveMarks(config, { models, overhead: new Set([1]), screen: null });
  return render(
    <AboveOverlay
      feed={feed}
      config={config}
      corners={resolveRoomFootprint(config)}
      marks={marks}
      markStrip={(strip) => stripMark(config, strip, false)}
      stops={[0xff0000]}
      picked={new Set(selected === null ? [] : [selected])}
      zone={null}
      lost={new Set()}
      away={new Map()}
      grid={null}
      onMenu={() => {}}
      panning={false}
      {...more}
    >
      {(scale, held, shaping) =>
        selected && (
          <AbovePicked
            config={config}
            selectedId={selected}
            nameOf={(id) => id}
            noteOf={(id) => (id.startsWith("usb") ? "COM3" : null)}
            models={models}
            hold={null}
            marks={marks}
            scale={scale}
            held={held}
            shaping={shaping}
            onHold={onHold}
            onFurnitureChange={onFurnitureChange}
            onTvChange={onTvChange}
            onMove={onMove}
          />
        )
      }
    </AboveOverlay>,
  );
}
const mark = (id: string) => document.querySelector<HTMLElement>(`[data-above="${id}"]:not([data-ring])`)!;
const STRIP = { stripId: "s", startX: 1, startY: 3, endX: 3, endY: 3, ledCount: 60, ledsPerMeter: 30, mountHeightMeters: 1.25 };
const drag = (el: Element, dx: number, dy: number, up = true) => {
  fireEvent.pointerDown(el, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
  fireEvent.pointerMove(el, { clientX: 100 + dx, clientY: 100 + dy, pointerId: 1 });
  if (up) fireEvent.pointerUp(el, { clientX: 100 + dx, clientY: 100 + dy, pointerId: 1 });
};

beforeEach(() => {
  for (const spy of [onHold, onFurnitureChange, onTvChange, onMove]) spy.mockReset();
});

describe("a press beside the picked piece", () => {
  const SEEN = ["pointerdown", "pointermove", "pointerup", "pointerleave"] as const;
  /** The sofa picked, with `there` lying under the pointer, and what the room under it all is told. */
  function over(there: { id: string; takes: boolean } | null) {
    const onPassed = vi.fn<() => void>();
    draw({}, { selected: "furniture-sofa", under: () => there, onPassed });
    const canvas = document.body.appendChild(document.createElement("canvas"));
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [canvas, document.body] });
    const told: string[] = [];
    for (const type of SEEN) canvas.addEventListener(type, (event) => told.push(`${type} ${event.clientX},${event.clientY}${event.shiftKey ? " shift" : ""}`));
    // A 10 px mark at 100, 100, in a target three times that.
    const at = (testId: string) => {
      const el = screen.getByTestId(testId);
      const mark = el.closest<HTMLElement>("[data-reach]")!;
      mark.getBoundingClientRect = () => new DOMRect(95, 95, 10, 10);
      return el;
    };
    const press = (el: Element, x: number, y: number, more = {}) => fireEvent.pointerDown(el, { button: 0, clientX: x, clientY: y, pointerId: 1, ...more });
    return { told, onPassed, at, press };
  }
  afterEach(() => {
    Reflect.deleteProperty(document, "elementsFromPoint");
    document.querySelector("body > canvas")?.remove();
  });

  it.each(["frame-handle-e", "frame-rotate", "gap-left"])("is the room's where %s only reaches and something lies there", (testId) => {
    const { told, onPassed, at, press } = over({ id: "hue-0", takes: true });
    const el = at(testId);
    expect(press(el, 112, 100, { shiftKey: true })).toBe(false);
    expect(told).toEqual(["pointerdown 112,100 shift"]);
    expect(onPassed).toHaveBeenCalledTimes(1);
    fireEvent.pointerMove(el, { clientX: 160, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(el, { clientX: 160, clientY: 100, pointerId: 1 });
    expect(onHold).not.toHaveBeenCalled();
    expect(onFurnitureChange).not.toHaveBeenCalled();
    expect(onMove).not.toHaveBeenCalled();
    expect(screen.getByTestId("gap-left")).not.toHaveFocus();
  });

  it("is the handle's on its own mark, whatever lies there, and where nothing it is meant for does", () => {
    const { told, at } = over({ id: "hue-0", takes: true });
    drag(at("frame-handle-e"), 50, 0);
    expect(onFurnitureChange).toHaveBeenCalledTimes(1);
    expect(told).toEqual([]);
    cleanup();
    const rug = over({ id: "furniture-rug", takes: false });
    const el = rug.at("frame-handle-e");
    rug.press(el, 112, 100);
    fireEvent.pointerMove(el, { clientX: 162, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(el, { clientX: 162, clientY: 100, pointerId: 1 });
    expect(onFurnitureChange).toHaveBeenCalledTimes(2);
    expect(rug.told).toEqual([]);
  });

  it("goes on to the room as a click when a handle it was on never moved", () => {
    const click = (x: number, more = {}) => {
      const el = screen.getByTestId("frame-handle-e");
      fireEvent.pointerDown(el, { button: 0, clientX: x, clientY: 100, pointerId: 1, ...more });
      fireEvent.pointerUp(el, { clientX: x, clientY: 100, pointerId: 1, ...more });
    };
    const lamp = over({ id: "hue-0", takes: true });
    lamp.at("frame-handle-e");
    click(100, { shiftKey: true });
    expect(lamp.told).toEqual(["pointerdown 100,100 shift", "pointerup 100,100 shift"]);
    cleanup();
    // Beside the mark on the bare floor it is a click there; on the mark it is nothing.
    const floor = over(null);
    floor.at("frame-handle-e");
    click(100);
    expect(floor.told).toEqual([]);
    click(112);
    expect(floor.told).toEqual(["pointerdown 112,100", "pointerup 112,100"]);
    expect(onHold).not.toHaveBeenCalled();
    // Pulled away and back it was a drag.
    const el = screen.getByTestId("frame-handle-e");
    floor.told.length = 0;
    floor.press(el, 112, 100);
    fireEvent.pointerMove(el, { clientX: 150, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(el, { clientX: 112, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(el, { clientX: 112, clientY: 100, pointerId: 1 });
    expect(floor.told).toEqual([]);
  });

  it("says what a press there is on before it is made", () => {
    const { told, at } = over({ id: "hue-0", takes: true });
    const el = at("frame-handle-e");
    fireEvent.pointerMove(el, { clientX: 112, clientY: 100 });
    expect(told).toEqual(["pointermove 112,100"]);
    expect(el).toHaveAttribute("data-yields");
    fireEvent.pointerMove(el, { clientX: 100, clientY: 100 });
    expect(el).not.toHaveAttribute("data-yields");
    expect(told).toEqual(["pointermove 112,100", "pointerleave 100,100"]);
    fireEvent.pointerMove(el, { clientX: 112, clientY: 100 });
    fireEvent.pointerOut(el, { clientX: 130, clientY: 100 });
    expect(el).not.toHaveAttribute("data-yields");
  });
});

describe("AboveOverlay", () => {
  it("numbers the lights where they stand, rings the one overhead, and says a strip's height", () => {
    draw({ hueChannels: [lamp(0, 0, 0), lamp(1, 0.4, 0)], usbStrips: [STRIP] });
    expect([mark("hue-0").textContent, mark("hue-0").style.left, mark("hue-0").style.top]).toEqual(["0", "250px", "200px"]);
    expect([...document.querySelectorAll("[data-ring]")].map((ring) => ring.getAttribute("data-above"))).toEqual(["hue-1"]);
    expect(document.querySelector('[data-above-height="usb-s"]')).toHaveTextContent("↕ 1.25 m");
  });

  // A strip pulled out, or on no port, read as one that shone.
  it("says beside a strip that it is not there to be lit, the screen's own one too", () => {
    const tv = { x: 1, y: 0.1, width: 1.2, height: 0.1, backlightStripId: "own" };
    const own = { ...STRIP, stripId: "own", startX: 1, startY: 0.15, endX: 2.2, endY: 0.15, mountHeightMeters: undefined };
    const said = (id: string) => document.querySelector(`[data-above-height="usb-${id}"]`)?.textContent ?? null;
    const { unmount } = draw({ usbStrips: [STRIP, own], tvAnchor: tv });
    expect([said("s"), said("own")]).toEqual(["↕ 1.25 m", null]);
    unmount();
    draw({ usbStrips: [STRIP, own], tvAnchor: tv }, { away: new Map([["usb-s", "No port"], ["usb-own", "Not connected"]]) });
    expect([said("s"), said("own")]).toEqual(["↕ 1.25 m · No port", "Not connected"]);
  });

  it("follows the frame the view has just drawn, and is gone with it", () => {
    draw({ hueChannels: [lamp(0, 0, 0)] });
    show({ ...FRAME, pxPerMetre: 200, x: -10, y: 5 });
    expect(mark("hue-0").style.left).toBe("500px");
    expect((screen.getByTestId("room-above").firstElementChild as HTMLElement).style.transform).toBe("translate(-10px, 5px)");
    show(null);
    expect(screen.queryByTestId("room-above")).toBeNull();
  });

  it("takes what is in the hand along, and a strip as its square has it", () => {
    draw({ hueChannels: [lamp(0, 0, 0), lamp(1, 0.4, 0)], usbStrips: [STRIP] });
    show({ ...FRAME, held: { ids: ["hue-0"], dx: 0.5, dy: -0.25, turn: 0, pivot: { x: 2.5, y: 2 } } });
    expect(mark("hue-0").style.transform).toContain("translate(50px, -25px)");
    expect(mark("hue-1").style.transform).toBe("");
    show({ ...FRAME, strip: { ...STRIP, mountHeightMeters: 2 }, squares: [{ x: 1, y: 3, picked: true }, { x: 2, y: 3, hollow: true }] });
    expect(document.querySelector('[data-above-height="usb-s"]')).toHaveTextContent("↕ 2.00 m");
    expect([...document.querySelectorAll("[data-square]")].map((s) => s.getAttribute("data-square"))).toEqual(["point", "leg"]);
  });

  it("takes a window and a door in the hand round the corner with it, its swing too", () => {
    const structures: RoomStructure[] = [
      { id: "w", kind: "window", x: 1, y: 0, width: 1, sillMeters: 0.9, heightMeters: 1.2 },
      { id: "d", kind: "door", x: 3, y: 0, width: 1, heightMeters: 2, hinge: "left", swing: "in" },
    ];
    draw({ structures }, { selected: "door-d" });
    const arc = () => mark("door-d").querySelector("path")!.getAttribute("d");
    // Hinged on the left as seen from the room, it opens down into it.
    expect(arc()).toMatch(/^M350 0A100 100 0 0 \d 250 100L250 0$/);
    expect(mark("door-d").querySelectorAll("path")).toHaveLength(4);
    show({ ...FRAME, held: { ids: ["door-d"], dx: 2, dy: 2, turn: 90, pivot: { x: 3, y: 0 } } });
    expect(mark("door-d").style.transform).toContain("rotate(90deg)");
    expect(mark("window-w").style.transform).toBe("");
    show({ ...FRAME, held: { ids: ["window-w"], dx: 0.5, dy: 0, turn: 0, pivot: { x: 1, y: 0 } } });
    expect(mark("window-w").style.transform).toContain("translate(50px, 0px)");
  });

  // A quarter turn of the desk brought its middle handle and its knob onto the word, and the screen's name lay over it.
  it("keeps the word of the screen's strip clear of the handles of a turned desk, and of the screen's name", () => {
    const desk: FurniturePlacement = { id: "d", type: "table", variant: "desk", x: 1.8, y: 1.5, width: 1.4, height: 0.7 };
    const map = { furniture: [desk], tvAnchor: { x: 2.2, y: 1.6, width: 0.6, height: 0.06, backlightStripId: "own" }, usbStrips: [{ ...STRIP, stripId: "own", startX: 2.2, startY: 1.63, endX: 2.8, endY: 1.63, mountHeightMeters: undefined }] };
    const word = () => {
      const { left, top, transform } = document.querySelector<HTMLElement>('[data-above-height="usb-own"]')!.style;
      expect(transform).toBe("");
      return [Number.parseInt(left, 10), Number.parseInt(top, 10)];
    };
    const away = new Map([["usb-own", "Not connected"]]);
    const placed = (selected: string | null, rotation = 0) => {
      const { unmount } = draw({ ...map, furniture: [{ ...desk, rotation }] }, { away, selected });
      const at = word();
      unmount();
      return at;
    };
    const before = placed(null);
    expect(before[1]).toBeGreaterThan(163);
    expect(placed("furniture-d")).toEqual(before);
    // The middle handles are at 185 now, 35 px to each side of the word's middle.
    for (const turn of [90, 270]) {
      expect(placed(null, turn)).toEqual(before);
      expect(placed("furniture-d", turn)[1]).toBeLessThan(163 - 20);
    }
    for (const picked of ["tv", "usb-own"]) expect(placed(picked)[1], picked).toBeLessThan(163 - 20);
  });

  // By the back wall the picked screen's name goes over it, and the word went behind the screen onto that name.
  it("keeps the word of the screen's strip clear of the picked piece's name and distances, wherever the view's foot has those", () => {
    const desk: FurniturePlacement = { id: "d", type: "table", variant: "desk", x: 2, y: 3.3, width: 1.4, height: 0.7, rotation: 180 };
    const tv = { x: 2.4, y: 3.92, width: 0.6, height: 0.06, backlightStripId: "own" };
    const own = { ...STRIP, stripId: "own", startX: 2.4, startY: 3.95, endX: 3, endY: 3.95, mountHeightMeters: undefined };
    const px = (value: string) => Number.parseFloat(value);
    type Rect = { what: string; left: number; right: number; top: number; bottom: number };
    const word = (dx = 0, dy = 0): Rect => {
      const { left, top } = document.querySelector<HTMLElement>('[data-above-height="usb-own"]')!.style;
      return { what: "word", left: px(left) + dx, right: px(left) + dx + 96, top: px(top) + dy, bottom: px(top) + dy + 20 };
    };
    const others = (): Rect[] => [
      ...[screen.getByText(/ m$/, { selector: '[class*="label"]' }).style].map(({ left, top }) => ({ what: "name", left: px(left) - 45, right: px(left) + 45, top: px(top), bottom: px(top) + 18 })),
      ...[...document.querySelectorAll<HTMLElement>("span[data-gap]")].map(({ dataset, style }) => ({ what: dataset.gap!, left: px(style.left), right: px(style.left) + 52, top: px(style.top), bottom: px(style.top) + 22 })),
    ];
    const over = (a: Rect) => others().filter((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom).map(({ what }) => what);
    const away = new Map([["usb-own", "Not connected"]]);
    for (const selected of ["tv", "furniture-d"]) {
      const { unmount } = draw({ furniture: [desk], tvAnchor: tv, usbStrips: [own] }, { away, selected });
      expect(others()).toHaveLength(selected === "tv" ? 5 : 4);
      for (let height = 500; height <= 660; height += 4) {
        show({ ...FRAME, height });
        expect(over(word()), `${selected} in ${height}`).toEqual([]);
      }
      unmount();
    }
    // In the hand its name turns over on the way to the foot, with nothing stored yet.
    draw({ furniture: [], tvAnchor: { ...tv, y: 2 }, usbStrips: [{ ...own, startY: 2.03, endY: 2.03 }] }, { away, selected: "tv" });
    for (let dy = 0; dy <= 1.92; dy += 0.04) {
      show({ ...FRAME, height: 560, held: { ids: ["tv"], dx: 0.3, dy, turn: 0, pivot: { x: 2.7, y: 2.03 } } });
      expect(over(word(30, dy * 100)), `carried ${dy.toFixed(2)}`).toEqual([]);
    }
  });

  it("takes what a turned desk carries round with it, and the screen's own strip as the screen goes, its word level", () => {
    const tv = { x: 1, y: 1.5, width: 1.2, height: 0.1, backlightStripId: "own" };
    const own = { ...STRIP, stripId: "own", startX: 1, startY: 1.55, endX: 2.2, endY: 1.55, mountHeightMeters: undefined };
    draw({ usbStrips: [STRIP, own], tvAnchor: tv }, { away: new Map([["usb-own", "Not connected"]]) });
    const chip = (id: string) => document.querySelector<HTMLElement>(`[data-above-height="${id}"]`)!;
    show({ ...FRAME, held: { ids: ["furniture-d", "tv", "usb-s"], dx: 0.5, dy: 0, turn: 90, pivot: { x: 2, y: 2 }, screenTurn: 180 } });
    expect(mark("usb-s").style.transform).toContain("rotate(90deg)");
    // Round the desk's middle with it, and the rest of the way on its own spot.
    expect(mark("usb-own").style.transform).toBe(`${mark("usb-s").style.transform} translate(160px, 155px) rotate(90deg) translate(-160px, -155px)`);
    expect(chip("usb-own").style.transform).toMatch(/^translate\(135px, 5(\.0+\d*)?px\)$/);
    // It runs down now, 1 m left of the desk's middle and from 1 m to 3 m: its height stands to the right of that.
    expect([chip("usb-s").style.transform, chip("usb-s").style.left, chip("usb-s").style.top]).toEqual(["translate(50px, 0px)", "109px", "190px"]);
  });

  // The room is built again a few times a second under a held key, and a number stood where its lamp was not yet.
  it("keeps the marks where the room was last drawn, until it is drawn as the map has it now", () => {
    const [was, now] = [room({ hueChannels: [lamp(0, 0, 0)] }), room({ hueChannels: [lamp(0, 0.4, 0)] })];
    const over = (config: RoomMapConfig) => (
      <AboveOverlay
        feed={feed}
        config={config}
        corners={resolveRoomFootprint(config)}
        marks={aboveMarks(config, { models: classifyFurniture(config), overhead: new Set(), screen: null })}
        markStrip={(strip) => stripMark(config, strip, false)}
        stops={[]}
        picked={new Set()}
        zone={null}
        lost={new Set()}
        away={new Map()}
        grid={null}
        onMenu={() => {}}
        panning={false}
      />
    );
    const { rerender } = render(over(was));
    show({ ...FRAME, drawn: was });
    rerender(over(now));
    expect(mark("hue-0").style.left).toBe("250px");
    show({ ...FRAME, drawn: now });
    expect(mark("hue-0").style.left).toBe("350px");
  });

  it("rings the edited zone's lights in its colour, and marks one the bridge has lost", () => {
    const zone = { id: "z" } as HueZone;
    draw({ hueChannels: [lamp(0, 0, 0, "z"), lamp(1, 0.4, 0)] }, { zone: { id: zone.id, colour: "rebeccapurple" }, lost: new Set(["hue-1"]) });
    expect([mark("hue-0").dataset.inZone, mark("hue-0").style.getPropertyValue("--zone")]).toEqual(["true", "rebeccapurple"]);
    expect([mark("hue-1").dataset.inZone, mark("hue-1").dataset.lost]).toEqual([undefined, "true"]);
  });

  // In a group only the one picked last was marked.
  it("marks every light and strip that is picked", () => {
    draw({ hueChannels: [lamp(0, 0, 0), lamp(1, 0.4, 0)], usbStrips: [STRIP] }, { picked: new Set(["hue-0", "usb-s"]) });
    expect([mark("hue-0").dataset.picked, mark("hue-1").dataset.picked]).toEqual(["true", undefined]);
    expect(mark("usb-s").querySelector('[class*="picked"]')).not.toBeNull();
  });

  it("draws the grid only where it is asked for", () => {
    const { unmount } = draw();
    expect(screen.queryByTestId("above-grid")).toBeNull();
    unmount();
    draw({}, { grid: { step: 1, stroke: 1 } });
    expect(screen.getByTestId("above-grid")).toBeInTheDocument();
  });
});

describe("AbovePicked", () => {
  const pick = (over: Partial<RoomMapConfig> = {}, selected = "furniture-sofa") => draw(over, { selected });

  it("says a piece's name and size, and how far it is from the four walls", () => {
    pick();
    expect(screen.getByText("furniture-sofa · 1.00 × 1.00 m")).toBeInTheDocument();
    expect(["left", "right", "top", "bottom"].map((side) => (screen.getByTestId(`gap-${side}`) as HTMLInputElement).value)).toEqual(["2.00", "2.00", "2.00", "1.00"]);
  });

  it("keeps the screen's distances to its sides between it and its height stick, wherever the walls are", () => {
    pick({ furniture: [], tvAnchor: { x: 2, y: 1.5, width: 1, height: 0.1 } }, "tv");
    const left = (side: string) => Number.parseFloat(screen.getByTestId(`gap-${side}`).closest<HTMLElement>("[data-gap]")!.style.left);
    // The stick starts 92 px from the screen's side (`SCREEN_GAP_PX`), and the chips are 52 px wide.
    expect(left("right")).toBeGreaterThan(300);
    expect(left("right") + 52).toBeLessThanOrEqual(300 + 92);
    expect(left("left")).toBeGreaterThanOrEqual(200 - 92);
    expect(left("left") + 52).toBeLessThan(200);
  });

  // At the front wall the key hint and the dock lay over both.
  it("keeps its name and the distance under it off what stands at the foot of the view", () => {
    pick();
    const name = () => screen.getByText(/^furniture-sofa · 1/);
    const below = () => document.querySelector<HTMLElement>('span[data-gap="bottom"]')!;
    const at = () => [name().style.top, below().style.top];
    const far = at();
    // It ends 330 px down the view, and the words over the dock begin 120 px from its foot.
    show({ ...FRAME, height: 600 });
    expect(at()).toEqual(far);
    expect(far[0]).toBe("308px");
    show({ ...FRAME, height: 480 });
    expect(at()).toEqual(["308px", "268px"]);
    show({ ...FRAME, height: 470 });
    expect(at()).toEqual(["146px", "268px"]);
    // Turned right round, its knob is no longer in the way there.
    cleanup();
    pick({ furniture: [{ ...SOFA, rotation: 180 }] });
    show({ ...FRAME, height: 470 });
    expect(name().style.top).toBe("174px");
    // Over it, the name has the distance there move up.
    cleanup();
    pick({ furniture: [{ ...SOFA, y: 0.9 }] });
    const above = () => document.querySelector<HTMLElement>('span[data-gap="top"]')!.style.top;
    expect(above()).toBe("34px");
    show({ ...FRAME, height: 360 });
    expect([name().style.top, above()]).toEqual(["36px", "10px"]);
  });

  it("has the height of a strip on the front wall past that wall, and in the room where the view's foot is there", () => {
    draw({ usbStrips: [{ ...STRIP, startY: 3.99, endY: 3.99 }] });
    const top = () => document.querySelector<HTMLElement>('[data-above-height="usb-s"]')!.style.top;
    show({ ...FRAME, height: 620 });
    expect(top()).toBe("414px");
    show({ ...FRAME, height: 540 });
    expect(top()).toBe("370px");
  });

  it("moves it by a distance typed, and names what that is to", () => {
    pick({ furniture: [SOFA, { ...SOFA, id: "t", x: 0.5, width: 0.5 }] });
    const field = screen.getByRole("spinbutton", { name: "roomMap:above.toPiece furniture-t" });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "0.4" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove.mock.calls[0]!.slice(0, 3)).toEqual(["furniture-sofa", expect.closeTo(1.4), 2]);
  });

  it("sizes it by a handle, shown as it goes and stored once when let go", () => {
    pick();
    const handle = screen.getByTestId("frame-handle-e");
    drag(handle, 50, 0, false);
    // Its middle a quarter metre to the right of where it was, in the scene's metres.
    expect(onHold).toHaveBeenLastCalledWith("furniture-sofa", { x: expect.closeTo(0.25), z: expect.closeTo(0.5), turn: 0, scaleX: 1.5, scaleZ: 1 });
    expect(screen.getByText("furniture-sofa · 1.50 × 1.00 m")).toBeInTheDocument();
    expect(onFurnitureChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(handle, { clientX: 150, clientY: 100, pointerId: 1 });
    expect(onHold).toHaveBeenLastCalledWith("furniture-sofa", null);
    expect(onFurnitureChange.mock.calls).toEqual([[{ ...SOFA, width: 1.5 }]]);
  });

  it("turns it about where its middle was as the knob was taken, and has what stands on it go round, not as it is sized", () => {
    pick();
    const frame = screen.getByTestId("selection-frame");
    const knob = screen.getByTestId("frame-rotate");
    frame.getBoundingClientRect = () => new DOMRect(200, 200, 100, 100);
    fireEvent.pointerDown(knob, { button: 0, clientX: 250, clientY: 180, pointerId: 1 });
    // Beside a wall it slides off it as it turns, and its middle with it.
    frame.getBoundingClientRect = () => new DOMRect(320, 200, 100, 100);
    fireEvent.pointerMove(knob, { clientX: 350, clientY: 250, pointerId: 1 });
    expect(onHold).toHaveBeenLastCalledWith("furniture-sofa", expect.objectContaining({ turn: expect.closeTo(Math.PI / 2), rides: true }));
    fireEvent.pointerUp(knob, { clientX: 350, clientY: 250, pointerId: 1 });
    expect(onFurnitureChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ rotation: 90 }));
    drag(screen.getByTestId("frame-handle-e"), 30, 0, false);
    expect(onHold.mock.lastCall![1]).not.toHaveProperty("rides");
  });

  it("gives a locked piece neither handles nor fields, only what there is to read", () => {
    pick({ furniture: [{ ...SOFA, locked: true }] });
    expect(screen.queryByTestId("frame-handle-e")).toBeNull();
    expect(screen.queryByTestId("gap-left")).toBeNull();
    expect(document.querySelector('span[data-gap="left"]')).toHaveTextContent("2.00 m");
  });

  it("widens the screen by its ends, and turns it by nothing", () => {
    const tv = { x: 1.5, y: 0.1, width: 1.2, height: 0.08 };
    pick({ tvAnchor: tv }, "tv");
    expect(screen.queryByTestId("frame-rotate")).toBeNull();
    drag(screen.getByTestId("frame-handle-e"), 30, 0);
    expect(onTvChange).toHaveBeenCalledTimes(1);
    expect(onTvChange.mock.calls[0]![0]).toMatchObject({ x: 1.5, width: expect.closeTo(1.5) });
  });

  // Eight handles round a foot 20 cm deep hid the monitor they were for.
  it("widens a second monitor by its panel's two ends and turns it, its foot as deep as it was", () => {
    const monitor = { id: "m", type: "other" as const, variant: "monitor" as const, x: 1.5, y: 1.4, width: 0.6, height: 0.2, rotation: 0 };
    pick({ furniture: [monitor] }, "furniture-m");
    expect(screen.queryAllByTestId(/^frame-handle-/).map((el) => el.dataset.testid)).toEqual(["frame-handle-w", "frame-handle-e"]);
    expect(screen.getByTestId("frame-rotate")).toBeInTheDocument();
    expect(screen.getByText("furniture-m · 0.60 m")).toBeInTheDocument();
    drag(screen.getByTestId("frame-handle-e"), 30, 0);
    expect(onFurnitureChange).toHaveBeenCalledExactlyOnceWith({ ...monitor, x: 1.5, y: 1.4, width: 0.9, height: 0.2 });
  });

  // Seen near, there was room for eight: a corner one stored a foot 0.30 to 0.44 m deep, and the panel jumped 12 cm.
  it.each([
    ["furniture-m", { furniture: [{ id: "m", type: "other" as const, variant: "monitor" as const, x: 1.5, y: 1.4, width: 0.6, height: 0.2, rotation: 0 }] }],
    ["tv", { tvAnchor: { x: 1.5, y: 1.4, width: 0.6, height: 0.05, screenKind: "monitor" as const } }],
    ["tv", { tvAnchor: { x: 1.5, y: 1.4, width: 1.2, height: 0.08 } }],
  ])("has two ends to take a screen by however near it is seen: %s", (id, over) => {
    pick(over, id);
    show({ ...FRAME, pxPerMetre: 900 });
    expect(screen.queryAllByTestId(/^frame-handle-/).map((el) => el.dataset.testid)).toEqual(["frame-handle-w", "frame-handle-e"]);
  });

  it("says how far a monitor's panel is from the wall it hangs on, not its foot", () => {
    pick({ furniture: [{ id: "m", type: "other", variant: "monitor", x: 1.5, y: 0.025, width: 0.6, height: 0.2, rotation: 180 }] }, "furniture-m");
    expect((screen.getByTestId("gap-top") as HTMLInputElement).value).toBe("0.10");
  });

  it("follows the hand with its frame and its distances, which take no typing then", () => {
    pick();
    show({ ...FRAME, held: { ids: ["furniture-sofa"], dx: 0.5, dy: 0, turn: 0, pivot: { x: 2.5, y: 2.5 } } });
    expect(document.querySelector('span[data-gap="left"]')).toHaveTextContent("2.50 m");
    expect(screen.queryByTestId("gap-left")).toBeNull();
    expect(screen.queryByTestId("frame-handle-e")).toBeNull();
  });

  it("turns the screen's frame as the hand does", () => {
    pick({ tvAnchor: { x: 1, y: 1.5, width: 1.2, height: 0.1 } }, "tv");
    show({ ...FRAME, held: { ids: ["tv"], dx: 0.5, dy: 0, turn: 90, pivot: { x: 1.6, y: 1.55 } } });
    const frame = screen.getByTestId("selection-frame").style;
    expect([frame.left, frame.top, frame.transform]).toEqual(["150px", "150px", "rotate(270deg)"]);
  });

  it("names a strip with its port, and leaves the words to its square while one is dragged", () => {
    pick({ usbStrips: [STRIP] }, "usb-s");
    expect(screen.getByTestId("above-name")).toHaveTextContent("usb-s · COM3");
    show({ ...FRAME, strip: STRIP });
    expect(screen.queryByTestId("above-name")).toBeNull();
  });
});

describe("AboveOverlay — a lamp of several zones", () => {
  it("has one number, with a line through where its zones are that goes with it in the hand", () => {
    const { hueChannels } = inLamps(room({ hueChannels: [lamp(4, -0.4, 0), lamp(5, 0, 0), lamp(6, 0.4, 0)].map((one, i) => ({ ...one, lightKey: `strip:${i}` })) }));
    const { container } = draw({ hueChannels });
    const run = container.querySelector<SVGGElement>("[data-run]")!;
    expect(container.querySelectorAll("[data-run]")).toHaveLength(1);
    expect(screen.getByText("4")).toBeInTheDocument();
    expect(screen.queryByText("5")).toBeNull();
    expect([...run.querySelectorAll("circle")].map((zone) => Math.round(Number(zone.getAttribute("cx"))))).toEqual([150, 250, 350]);
    show({ ...FRAME, held: { ids: ["hue-4"], dx: 0.5, dy: 0, turn: 0, pivot: { x: 2.5, y: 2 } } });
    expect(run.style.transform).toContain("translate(50px, 0px)");
  });
});
