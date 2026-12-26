import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type LightingControlActions, LightingControlProvider, type LightingControlState } from "@/features/mode/state/lightingControl";
import { __forgetPaintingForTests } from "@/features/mode/ui/solid/useSolidColorDraft";
import type { LightingModeConfig, SolidColorPayload } from "@/shared/contracts/mode";
import { PAINT_LENGTH, type PaintLook } from "@/shared/contracts/painting";
import { kelvinToRgb } from "@/shared/lib/color";

import type { ListedLight } from "../../../model/lightList";
import { lightNow } from "../../dock/__tests__/renderCard";
import { RoomLightsPanel } from "../RoomLightsPanel";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key) }),
}));

const listed = (id: string, name: string, paintKey: string | null): ListedLight => ({
  id,
  light: { id, kind: "usb", name, zone: null, family: null, lightCount: null, lightIds: [], ghost: false, unread: false, unmatched: false, stripId: null, paintKey: null },
  lightId: id,
  paintKey,
  group: "strips",
  look: "bulb",
  now: lightNow("connected", null),
  word: null,
});
const LIGHTS = [listed("a", "Desk", "desk"), listed("b", "Lamp", "hue:lamp"), listed("c", "Drawing", null)];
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
        <RoomLightsPanel
          id="list"
          listed={LIGHTS}
          picked={LIGHTS.filter(({ id }) => picked.includes(id))}
          isAll={picked.length === 0}
          colour="#ff0000"
          controlsOf={() => ({ blink: { busy: false, blocked: null, failure: null, onPress: () => {} }, turn: null })}
          onPick={(id, additive) => setPicked(additive ? [...picked, id] : [id])}
          onPickAll={setPicked}
          onHint={() => {}}
          onClose={() => {}}
        />
      </LightingControlProvider>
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
