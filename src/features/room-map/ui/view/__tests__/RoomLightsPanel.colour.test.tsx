import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type LightingControlActions, LightingControlProvider, type LightingControlState } from "@/features/mode/state/lightingControl";
import { __forgetPaintingForTests } from "@/features/mode/ui/solid/useSolidColorDraft";
import type { LightingModeConfig, SolidColorPayload } from "@/shared/contracts/mode";
import { PAINT_LENGTH, type PaintLook } from "@/shared/contracts/painting";
import { kelvinToRgb } from "@/shared/lib/color";

import { lightsStore } from "@/features/lights/state/lightsStore";
import { LAYOUT, lightsNow, stripRow } from "@/test/lights";

import type { ListedLight } from "../../../model/lightList";
import { lightNow } from "../../dock/__tests__/renderCard";
import { LightBar } from "../LightBar";
import { WHITE_LESS_PX } from "../LightPaintControls";
import { RoomLightsPanel } from "../RoomLightsPanel";
import { useLightPaint } from "../useLightPaint";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key) }),
}));

const listed = (id: string, name: string, paintKey: string | null, over: Partial<ListedLight> = {}): ListedLight => ({
  id,
  light: { id, kind: "usb", name, zone: null, family: null, lightCount: null, lightIds: [], ghost: false, unread: false, unmatched: false, stripId: null, zones: 1, paintKey: null },
  lightId: paintKey,
  paintKey,
  group: "strips",
  look: "bulb",
  now: lightNow("connected", null),
  word: null,
  ...over,
});
const LAMP = listed("b", "Lamp", "hue:lamp", { group: "hue" });
const LIGHTS = [listed("a", "Desk", "desk"), { ...LAMP, light: { ...LAMP.light, zones: 5 } }, listed("c", "Drawing", null)];
const RED = { r: 255, g: 0, b: 0 };
const SOLID: SolidColorPayload = { ...RED, brightness: 0.8 };
const own = (look: PaintLook) => [{ from: 0, to: PAINT_LENGTH, ...look }];

/** As Rust answers: what names no painting keeps it. */
function open(first: LightingModeConfig) {
  const sent: LightingModeConfig[] = [];
  let show: (mode: LightingModeConfig) => void = () => {};
  function Harness() {
    const [mode, setMode] = useState(first);
    const [picked, setPicked] = useState<readonly string[]>([]);
    show = setMode;
    const state: LightingControlState = { lightingMode: mode, isModeTransitioning: false, hueHeldOutReason: null, forApp: false, endedTestRun: 0, calibration: undefined, localSink: null, bootstrapDone: true };
    const actions: LightingControlActions = {
      changeMode: (next) => {
        sent.push(next);
        const { painted = mode.solid?.painted, ...solid } = next.solid ?? mode.solid ?? SOLID;
        setMode({ ...mode, ...next, solid: { ...solid, ...(painted && Object.keys(painted).length > 0 ? { painted } : {}) } });
      },
      switchLight: async () => {},
      stopHue: async () => {},
    };
    return (
      <LightingControlProvider state={state} actions={actions}>
        <Panel picked={picked} setPicked={setPicked} />
      </LightingControlProvider>
    );
  }
  function Panel({ picked, setPicked }: { picked: readonly string[]; setPicked: (ids: readonly string[]) => void }) {
    const chosen = LIGHTS.filter(({ id }) => picked.includes(id));
    const paints = useLightPaint(chosen);
    return (
      <>
        <RoomLightsPanel
          id="list"
          listed={LIGHTS}
          picked={chosen}
          paints={paints}
          isAll={picked.length === 0}
          colour="#ff0000"
          controlsOf={() => ({ blink: { busy: false, blocked: null, failure: null, onPress: () => {} }, turn: null, onScreen: null })}
          onPick={(id, additive) => setPicked(additive ? [...picked, id] : [id])}
          onPickAll={setPicked}
          onHint={() => {}}
          onClose={() => {}}
        />
        {paints.along && <LightBar along={paints.along} all={paints.all} background={paints.backgroundOf(chosen[0]!)?.css ?? null} />}
      </>
    );
  }
  render(<Harness />);
  return { sent, show: (mode: LightingModeConfig) => act(() => show(mode)) };
}
const settle = () => act(() => void vi.advanceTimersByTime(200));
const press = (testId: string) => {
  fireEvent.click(screen.getByTestId(testId));
  settle();
};
const row = (name: RegExp, more = {}) => {
  fireEvent.click(screen.getAllByRole("button", { name }).find((button) => button.dataset.row)!, more);
};
const recent = (hex: string) => {
  fireEvent.click(screen.getByTitle(hex));
  settle();
};
const brightness = (value: string) => {
  fireEvent.change(screen.getByTestId("list-brightness"), { target: { value } });
  settle();
};
const last = <T,>(list: readonly T[]) => list[list.length - 1];

beforeEach(() => {
  // Ten LEDs a side, from the top left.
  lightsStore.ingest(lightsNow(stripRow("lit", { id: "desk", layout: LAYOUT })));
  vi.useFakeTimers();
  __forgetPaintingForTests();
  window.localStorage.setItem("lm-recent-colors", JSON.stringify(["#0000ff", "#00ff00"]));
});
afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
});

describe("the colour under the list", () => {
  it("is that of all with nothing picked, and takes back what single lights had", () => {
    const { sent } = open({ kind: "solid", solid: { ...SOLID, painted: { desk: own({ r: 1, g: 2, b: 3 }) } } });
    expect(screen.getByRole("img", { name: "roomMap:view.list.ownColour" })).toBeInTheDocument();
    recent("#0000FF");
    expect(sent).toEqual([{ kind: "solid", solid: { r: 0, g: 0, b: 255, brightness: 0.8, painted: {} } }]);
    expect(screen.queryByRole("img", { name: "roomMap:view.list.ownColour" })).toBeNull();
  });

  // The press moved from under the pointer, or a white kept the wheel's place as a hole.
  it("gives way at the panel's foot for a white, by what the wheel is taller", () => {
    open({ kind: "solid", solid: SOLID });
    const panel = screen.getByTestId("room-lights-panel");
    const less = () => Number(/100% - (\d+)px/.exec(panel.style.maxHeight)![1]);
    const [top, wheel] = [panel.style.top, less()];
    expect(panel.style.bottom).toBe("");
    press("list-tone-white");
    expect([panel.style.top, less() - wheel]).toEqual([top, WHITE_LESS_PX]);
    press("list-tone-colour");
    expect(less()).toBe(wheel);
  });

  it("gives the colours before back while nothing else has come, at the brightness of now", () => {
    const painted = { desk: own({ r: 1, g: 2, b: 3 }) };
    const { sent, show } = open({ kind: "solid", solid: { ...SOLID, painted } });
    expect(screen.queryByTestId("list-take-back")).toBeNull();
    recent("#0000FF");
    recent("#00FF00");
    brightness("40");
    press("list-take-back");
    expect(last(sent)).toEqual({ kind: "solid", solid: { ...SOLID, brightness: 0.4, painted } });
    expect(screen.queryByTestId("list-take-back")).toBeNull();
    recent("#0000FF");
    show({ kind: "solid", solid: { r: 9, g: 9, b: 9, brightness: 1 } });
    expect(screen.queryByTestId("list-take-back")).toBeNull();
  });

  it("names no painting at a turn of everybody's brightness", () => {
    const { sent } = open({ kind: "solid", solid: { ...SOLID, painted: { desk: own({ r: 1, g: 2, b: 3 }) } } });
    brightness("40");
    expect(sent).toEqual([{ kind: "solid", solid: { ...SOLID, brightness: 0.4 } }]);
  });

  it("is of the lights that are picked alone, with a brightness beside everybody's", () => {
    const { sent } = open({ kind: "solid", solid: SOLID });
    row(/^Desk/);
    expect(screen.getByTestId("list-brightness")).toHaveValue("100");
    recent("#0000FF");
    row(/^Lamp/, { shiftKey: true });
    brightness("30");
    expect(last(sent)).toEqual({ kind: "solid", solid: { ...SOLID, painted: { desk: own({ r: 0, g: 0, b: 255, share: 30 }), "hue:lamp": own({ ...RED, share: 30 }) } } });
    press("list-tone-white");
    expect(last(sent)?.solid?.painted?.["hue:lamp"]).toEqual(own({ ...kelvinToRgb(4000), kelvin: 4000, share: 30 }));
  });

  it("gives what is picked the colour of the others again", () => {
    const painted = { desk: own({ r: 1, g: 2, b: 3 }), "hue:lamp": own({ r: 4, g: 5, b: 6 }) };
    const { sent } = open({ kind: "solid", solid: { ...SOLID, painted } });
    row(/^Desk/);
    press("list-take-back");
    expect(last(sent)?.solid?.painted).toEqual({ "hue:lamp": own({ r: 4, g: 5, b: 6 }) });
    row(/^Lamp/);
    press("list-take-back");
    expect(last(sent)?.solid?.painted).toEqual({});
  });

  it("is not there for a strip drawn for no light", () => {
    open({ kind: "solid", solid: SOLID });
    row(/^Drawing/);
    expect(screen.queryByTestId("list-colour")).toBeNull();
    expect(screen.getByTestId("list-without")).toHaveTextContent('{"name":"Drawing"}');
    // Beside one that can, it is said as well: the wheel is not for it.
    row(/^Desk/, { shiftKey: true });
    expect(screen.getByTestId("list-colour")).toBeInTheDocument();
    expect(screen.getByTestId("list-without")).toHaveTextContent('{"name":"Drawing"}');
    row(/^Desk/);
    expect(screen.queryByTestId("list-without")).toBeNull();
  });

  it("says in a film where colours show, and goes there with the kind alone, which brings them", () => {
    const { sent } = open({ kind: "ambilight", solid: { ...SOLID, painted: { desk: own({ r: 1, g: 2, b: 3 }) } } });
    expect(screen.getByText(/colourElsewhere/)).toBeInTheDocument();
    expect(screen.queryByTestId("list-colour")).toBeNull();
    expect(screen.getByRole("img", { name: "roomMap:view.list.ownColour" })).toBeInTheDocument();
    press("list-to-solid");
    expect(sent).toEqual([{ kind: "solid" }]);
    expect(screen.getByTestId("list-colour")).toBeInTheDocument();
  });
});

describe("the light end to end, in the dock's card", () => {
  const bar = () => screen.getByTestId("light-bar-line");
  const at = (x: number) => ({ pointerId: 1, clientX: x, button: 0 });
  const drag = (from: number, to: number, on: Element = bar()) => {
    fireEvent.pointerDown(on, at(from));
    fireEvent.pointerMove(bar(), at(to));
    fireEvent.pointerUp(bar(), at(to));
  };
  const side = (name: string) => screen.getByRole("button", { name });
  const stretch = () => screen.queryByTestId("light-bar-stretch")?.getAttribute("aria-valuetext") ?? null;
  // Ten pixels to an LED.
  beforeEach(() => void vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 14)));
  afterEach(() => void vi.restoreAllMocks());

  it("colours the side that is pressed, and is the whole strip again at a second press", () => {
    const { sent } = open({ kind: "solid", solid: SOLID });
    row(/^Desk/);
    expect(stretch()).toBeNull();
    fireEvent.click(side("roomMap:view.list.sides.right"));
    expect(screen.getByTestId("list-heading")).toHaveTextContent("Desk · roomMap:view.list.sides.right");
    recent("#0000FF");
    expect(last(sent)?.solid?.painted).toEqual({ desk: [{ from: 2500, to: 5000, r: 0, g: 0, b: 255 }] });
    drag(150, 151);
    expect(stretch()).toBeNull();
    recent("#00FF00");
    expect(last(sent)?.solid?.painted).toEqual({ desk: own({ r: 0, g: 255, b: 0 }) });
  });

  it("takes any stretch by a drag, caught by a corner, and lets its ends be pulled", () => {
    open({ kind: "solid", solid: SOLID });
    row(/^Desk/);
    drag(32, 95);
    expect(stretch()).toBe('roomMap:view.list.ledsOf {"from":4,"to":10}');
    drag(100, 171, document.querySelector('[data-end="to"]')!);
    expect(stretch()).toBe('roomMap:view.list.ledsOf {"from":4,"to":17}');
    // Pulled over the other end it goes on from there.
    drag(30, 252, document.querySelector('[data-end="from"]')!);
    expect(stretch()).toBe('roomMap:view.list.ledsOf {"from":18,"to":25}');
  });

  it("catches the edge of a colour, and takes just the stretch back", () => {
    const painted = { desk: [{ from: 0, to: 3250, r: 1, g: 2, b: 3 }] };
    const { sent } = open({ kind: "solid", solid: { ...SOLID, painted } });
    row(/^Desk/);
    drag(200, 137);
    expect(stretch()).toBe('roomMap:view.list.ledsOf {"from":14,"to":20}');
    expect(screen.queryByTestId("list-take-back")).toBeNull();
    drag(50, 0);
    press("list-take-back");
    expect(last(sent)?.solid?.painted).toEqual({ desk: [{ from: 1250, to: 3250, r: 1, g: 2, b: 3 }] });
  });

  it("goes by the keys: along, its length with ⇧, and at Esc the whole again", () => {
    const { sent } = open({ kind: "solid", solid: SOLID });
    row(/^Desk/);
    drag(0, 30);
    const slider = () => screen.getByTestId("light-bar-stretch");
    expect(document.activeElement).toBe(slider());
    fireEvent.keyDown(slider(), { key: "ArrowRight" });
    fireEvent.keyDown(slider(), { key: "ArrowRight", shiftKey: true });
    expect(stretch()).toBe('roomMap:view.list.ledsOf {"from":2,"to":5}');
    for (let i = 0; i < 9; i += 1) fireEvent.keyDown(slider(), { key: "ArrowLeft", shiftKey: true });
    fireEvent.keyDown(slider(), { key: "PageUp" });
    for (let i = 0; i < 9; i += 1) fireEvent.keyDown(slider(), { key: "PageUp" });
    expect(stretch()).toBe('roomMap:view.list.ledsOf {"from":40,"to":40}');
    fireEvent.keyDown(slider(), { key: "Escape" });
    expect(stretch()).toBeNull();
    expect(sent).toEqual([]);
  });

  it("is the whole light again when one is picked anew", () => {
    open({ kind: "solid", solid: SOLID });
    row(/^Desk/);
    fireEvent.click(side("roomMap:view.list.sides.right"));
    row(/^Lamp/);
    row(/^Desk/);
    expect(stretch()).toBeNull();
  });

  it("says that no more colours fit, sends none, and takes it back at the next change that fits", () => {
    const desk = Array.from({ length: 32 }, (_, i) => ({ from: i * 300, to: i * 300 + 200, r: i, g: 0, b: 0 }));
    const { sent } = open({ kind: "solid", solid: { ...SOLID, painted: { desk } } });
    row(/^Desk/);
    drag(385, 395);
    recent("#0000FF");
    expect(screen.getByTestId("list-full")).toHaveTextContent("roomMap:view.list.full");
    expect(sent).toEqual([]);
    fireEvent.keyDown(screen.getByTestId("light-bar-stretch"), { key: "Escape" });
    expect(screen.queryByTestId("list-full")).toBeNull();
    recent("#0000FF");
    expect(last(sent)?.solid?.painted).toEqual({ desk: own({ r: 0, g: 0, b: 255 }) });
  });

  it("splits a strip of a single side by the keys", () => {
    lightsStore.ingest(lightsNow(stripRow("lit", { id: "desk", layout: { ...LAYOUT, counts: { top: 40, right: 0, bottom: 0, left: 0 }, totalLeds: 40 } })));
    open({ kind: "solid", solid: SOLID });
    row(/^Desk/);
    fireEvent.click(side("roomMap:view.list.sides.top"));
    const slider = screen.getByTestId("light-bar-stretch");
    expect(document.activeElement).toBe(slider);
    fireEvent.keyDown(slider, { key: "ArrowRight", shiftKey: true });
    expect(stretch()).toBe('roomMap:view.list.ledsOf {"from":1,"to":2}');
    fireEvent.click(side("roomMap:view.list.sides.top"));
    expect(stretch()).toBeNull();
  });

  it("goes by the zones of a lamp that has several, and starts whole on the next light", () => {
    const { sent } = open({ kind: "solid", solid: SOLID });
    row(/^Lamp/);
    drag(100, 230);
    expect(stretch()).toBe('roomMap:view.list.zonesOf {"from":2,"to":3}');
    brightness("50");
    expect(last(sent)?.solid?.painted).toEqual({ "hue:lamp": [{ from: 2000, to: 6000, ...RED, share: 50 }] });
    row(/^Desk/);
    expect(stretch()).toBeNull();
  });

  it("is not there for a strip nobody laid out, for several, and in a film", () => {
    lightsStore.ingest(lightsNow(stripRow("lit", { id: "desk" })));
    const { show } = open({ kind: "solid", solid: SOLID });
    row(/^Desk/);
    expect(screen.queryByTestId("light-bar")).toBeNull();
    row(/^Lamp/);
    expect(screen.getByTestId("light-bar")).toBeInTheDocument();
    show({ kind: "ambilight" });
    expect(screen.queryByTestId("light-bar")).toBeNull();
    show({ kind: "solid", solid: SOLID });
    row(/^Desk/, { shiftKey: true });
    expect(screen.queryByTestId("light-bar")).toBeNull();
  });
});
