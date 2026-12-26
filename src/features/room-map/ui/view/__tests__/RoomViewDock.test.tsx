import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import type { ViewLight } from "../../../model/viewLights";
import type { LightNow } from "../../../state/useUsbStripStatus";
import { lightNow, NAMES } from "../../dock/__tests__/renderCard";
import type { PaletteHueArea } from "../../dock/HueAreaNote";
import type { Blink } from "../hueBlink";
import { RoomViewDock, type RoomViewDockProps } from "../RoomViewDock";
import type { LightSwitch } from "../useLightControls";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

const light = (over: Partial<ViewLight> & Pick<ViewLight, "id" | "kind" | "name">): ViewLight => ({
  zone: null,
  family: null,
  lightCount: null,
  lightIds: [],
  ghost: false,
  unread: false,
  unmatched: false,
  stripId: null,
  zones: 1,
  paintKey: null,
  ...over,
});
const SHELF = light({ id: "hue-0", kind: "hue", name: "Shelf", family: "floorLamp", zone: "Sofa" });
const DESK = light({ id: "usb-s1", kind: "usb", name: "Desk", stripId: "s1" });

const blinkOf = (over: Partial<Blink> = {}): Blink => ({ busy: false, blocked: null, failure: null, onPress: vi.fn<() => void>(), ...over });
const turnOf = (on: boolean): LightSwitch => ({ on, busy: false, hint: null, onChange: vi.fn<(on: boolean) => void>() });

function props(over: Partial<RoomViewDockProps> = {}): RoomViewDockProps {
  return {
    hue: null,
    selected: null,
    several: 0,
    count: { all: 2, on: 2, hue: 1, painted: 0 },
    level: 0.8,
    colour: "#ffcc88",
    names: NAMES,
    list: { open: false, id: "list", buttonRef: createRef(), onReach: vi.fn<() => void>(), onToggle: vi.fn<() => void>() },
    onBack: vi.fn<() => void>(),
    onEdit: vi.fn<() => void>(),
    onFocusStage: vi.fn<() => void>(),
    ...over,
  };
}
const open = (over: Partial<RoomViewDockProps> = {}) => {
  const all = props(over);
  render(<RoomViewDock {...all} />);
  return all;
};
const setOnScreen = vi.fn<() => void>();
const card = (of: ViewLight, now: LightNow = lightNow("connected", of.kind === "usb" ? "COM3" : null), blink = blinkOf(), turn: LightSwitch | null = null) => ({ light: of, now, controls: { blink, turn, onScreen: { blocked: false, onPress: setOnScreen } } });
const announced = () => screen.getAllByRole("status").find((element) => element.classList.contains("sr-only"))?.textContent;

describe("RoomViewDock", () => {
  it("opens the list, and has all the lights in one line beside the button", () => {
    const { list } = open();
    const button = screen.getByRole("button", { name: "roomMap:view.lights.label" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(button);
    expect(list.onToggle).toHaveBeenCalledTimes(1);
    expect(screen.getByText('roomMap:view.hover.on {"percent":80} · roomMap:view.lightCount {"count":2}')).toBeInTheDocument();
  });

  it("counts those that are on while one of them is not, and says off when the room is", () => {
    const view = render(<RoomViewDock {...props({ count: { all: 25, on: 23, hue: 12, painted: 0 } })} />);
    expect(screen.getByText('roomMap:view.list.onOf {"on":23,"total":25,"percent":80}')).toBeInTheDocument();
    view.rerender(<RoomViewDock {...props({ level: null })} />);
    expect(screen.getByText("roomMap:view.hover.off")).toBeInTheDocument();
  });

  it("says where lights are added in a room without any, and why there is no Hue light", () => {
    const view = render(<RoomViewDock {...props({ count: { all: 0, on: 0, hue: 0, painted: 0 } })} />);
    expect(screen.getByText("roomMap:view.lights.empty")).toBeInTheDocument();
    const area: PaletteHueArea = { state: { kind: "not-configured", orphanedAreaId: false }, zoneCount: 0, lightCount: 0, channelsStatus: null, refreshing: false };
    view.rerender(<RoomViewDock {...props({ count: { all: 1, on: 1, hue: 0, painted: 0 }, hue: area })} />);
    expect(screen.getByText("roomMap:hueZones.areaState.notConfiguredTitle")).toBeInTheDocument();
    view.rerender(<RoomViewDock {...props({ count: { all: 1, on: 1, hue: 1, painted: 0 }, hue: area })} />);
    expect(screen.queryByText("roomMap:hueZones.areaState.notConfiguredTitle")).toBeNull();
  });

  it("goes back at Esc or from the keys to the list's button, and by the pointer to the room", () => {
    const { onBack, onFocusStage } = open({ selected: card(SHELF) });
    fireEvent.keyDown(screen.getByTestId("view-card-back"), { key: "Escape" });
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByTestId("view-lights-button"));
    fireEvent.click(screen.getByTestId("view-card-back"), { detail: 1 });
    expect([onBack, onFocusStage].map((fn) => vi.mocked(fn).mock.calls.length)).toEqual([2, 1]);
  });

  it("announces what is picked elsewhere and leaves focus alone", () => {
    const view = render(<RoomViewDock {...props()} />);
    view.rerender(<RoomViewDock {...props({ selected: card(SHELF) })} />);
    expect(announced()).toBe('roomMap:view.selected {"name":"Shelf"}');
    expect(document.activeElement).toBe(document.body);
    view.rerender(<RoomViewDock {...props({ several: 3 })} />);
    expect(announced()).toContain('{\\"count\\":3}');
  });

  it("says how a light stands: what stops it first, then the facts", () => {
    const view = render(<RoomViewDock {...props({ selected: card(SHELF) })} />);
    expect(screen.getByText('roomMap:view.hover.on {"percent":80} · Sofa · roomMap:view.family.floorLamp')).toBeInTheDocument();
    view.rerender(<RoomViewDock {...props({ selected: card(DESK, lightNow("disconnected", "COM3")) })} />);
    expect(screen.getByText("lights:state.notConnected · COM3")).toBeInTheDocument();
    view.rerender(<RoomViewDock {...props({ selected: card({ ...SHELF, ghost: true }) })} />);
    expect(screen.getByText("roomMap:inspector.hueGhostShort")).toBeInTheDocument();
  });

  it("sets the lamp on the real screen, unless the list has that beside it", () => {
    const view = render(<RoomViewDock {...props({ selected: card(SHELF) })} />);
    fireEvent.click(screen.getByTestId("view-card-on-screen"));
    expect(setOnScreen).toHaveBeenCalledTimes(1);
    view.rerender(<RoomViewDock {...props({ selected: card(SHELF), list: { ...props().list, open: true } })} />);
    expect(screen.queryByTestId("view-card-on-screen")).toBeNull();
  });

  it("blinks the light, or first turns on the one that is off", () => {
    const [blink, turn] = [blinkOf(), turnOf(false)];
    const view = render(<RoomViewDock {...props({ selected: card(DESK, undefined, blink, turnOf(true)) })} />);
    fireEvent.click(screen.getByTestId("dock-blink"));
    expect(blink.onPress).toHaveBeenCalledTimes(1);
    view.rerender(<RoomViewDock {...props({ selected: card(DESK, undefined, blink, turn) })} />);
    expect(screen.queryByTestId("dock-blink")).toBeNull();
    fireEvent.click(screen.getByTestId("view-card-on"));
    expect(turn.onChange).toHaveBeenCalledWith(true);
  });

  it("leaves both to the list while that is open", () => {
    open({ selected: card(DESK, undefined, blinkOf({ failure: "why" }), turnOf(false)), list: { ...props().list, open: true } });
    expect(screen.queryByTestId("dock-blink")).toBeNull();
    expect(screen.queryByTestId("view-card-on")).toBeNull();
    expect(screen.queryByText("why")).toBeNull();
    expect(screen.getByTestId("view-card-edit")).toBeInTheDocument();
  });

  it("says why a blink did not reach the light, whole", () => {
    open({ selected: card(SHELF, undefined, blinkOf({ failure: "why" })) });
    expect(screen.getByText("why")).toHaveAttribute("role", "status");
    expect(screen.getByText("roomMap:view.blinkFailed")).toBeInTheDocument();
  });

  it("leads to Edit, or to a place in the room for one that has none", () => {
    const { onEdit } = open({ selected: card(SHELF) });
    fireEvent.click(screen.getByTestId("view-card-edit"));
    expect(onEdit).toHaveBeenCalledTimes(1);
    const onPlace = vi.fn<() => void>();
    open({ selected: card(DESK), onEdit: undefined, onPlace });
    fireEvent.click(screen.getByTestId("view-card-place"));
    expect(onPlace).toHaveBeenCalledTimes(1);
  });
});

describe("RoomViewDock — a house light", () => {
  const PENDANT = light({ id: "decor-dining", kind: "decor", name: "Pendant", family: "pendant" });

  it("offers only a Hue light to take its place, and lands on the card of that one", () => {
    vi.useFakeTimers();
    const onDrive = vi.fn<(channelIndex: number) => void>();
    function Harness() {
      const [driven, setDriven] = useState(false);
      return (
        <RoomViewDock
          {...props({
            selected: driven ? card(SHELF) : { light: PENDANT, controls: null },
            channels: [{ channelIndex: 2, x: 0, y: 0, z: 0 }],
            onDrive: (channelIndex) => {
              onDrive(channelIndex);
              setDriven(true);
            },
          })}
        />
      );
    }
    render(<Harness />);
    expect(screen.queryByTestId("dock-blink")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:inspector.decorDriveLabel" }));
    fireEvent.click(screen.getAllByRole("option")[0]!);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    vi.useRealTimers();
    expect(onDrive).toHaveBeenCalledWith(2);
    expect(document.activeElement).toBe(screen.getByTestId("view-card-back"));
    expect(announced()).toBe("");
  });
});
