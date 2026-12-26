import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ListedLight, LightGroupId } from "../../../model/lightList";
import { lightNow } from "../../dock/__tests__/renderCard";
import { RoomLightsPanel, type RoomLightsPanelProps } from "../RoomLightsPanel";
import { useLightPaint } from "../useLightPaint";
import type { LightControls } from "../useLightControls";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key) }),
}));

const listed = (id: string, name: string, group: LightGroupId = "hue", over: Partial<ListedLight> = {}): ListedLight => ({
  id,
  light: { id, kind: group === "hue" ? "hue" : "usb", name, zone: null, family: null, lightCount: null, lightIds: [], ghost: false, unread: false, unmatched: false, stripId: null, zones: 1, paintKey: null },
  paintKey: group === "hue" ? `hue:${id}` : id,
  lightId: group === "hue" ? "hue" : id,
  group,
  look: "bulb",
  now: lightNow("connected", null),
  word: null,
  ...over,
});
const FEW = [listed("hue-0", "Shelf"), listed("hue-1", "Işık tüpü"), listed("usb-s1", "Desk", "strips", { word: "lights:state.off" })];
const MANY = [...Array.from({ length: 8 }, (_, i) => listed(`hue-${i}`, `Spot ${i}`)), listed("hue-8", "Işık tüpü"), listed("usb-s1", "Desk", "strips"), listed("light-hall", "Hall", "apart")];

const controls = (over: Partial<LightControls> = {}): LightControls => ({ blink: { busy: false, blocked: null, failure: null, onPress: vi.fn<() => void>() }, turn: null, onScreen: null, ...over });

function open(lights: readonly ListedLight[], over: Partial<RoomLightsPanelProps> = {}) {
  const on = { hint: vi.fn<RoomLightsPanelProps["onHint"]>(), close: vi.fn<() => void>() };
  let ids: readonly string[] = [];
  let set: (next: readonly string[]) => void = () => {};
  function Harness() {
    const [picked, setPicked] = useState<readonly string[]>([]);
    [ids, set] = [picked, setPicked];
    const chosen = lights.filter(({ id }) => picked.includes(id));
    const paints = useLightPaint(chosen);
    return (
      <RoomLightsPanel
        id="list"
        listed={lights}
        picked={chosen}
        paints={paints}
        isAll={picked.length === 0}
        colour="#ffcc88"
        controlsOf={() => controls()}
        onPick={(id, additive) => setPicked(!additive ? [id] : picked.includes(id) ? picked.filter((one) => one !== id) : [...picked, id])}
        onPickAll={setPicked}
        onHint={on.hint}
        onClose={on.close}
        {...over}
      />
    );
  }
  render(<Harness />);
  return { ...on, picked: () => ids, pickElsewhere: (next: readonly string[]) => act(() => set(next)) };
}
/** As it stands when it is opened by a key. */
function FocusHarness({ picked }: { picked: readonly string[] }) {
  const chosen = FEW.filter(({ id }) => picked.includes(id));
  return <RoomLightsPanel id="list" listed={FEW} picked={chosen} paints={useLightPaint(chosen)} isAll={picked.length === 0} colour={null} controlsOf={() => controls()} onPick={() => {}} onPickAll={() => {}} onHint={() => {}} takesFocus onClose={() => {}} />;
}
const row = (name: string | RegExp) => screen.getByRole("button", { name });
const rows = () => screen.getAllByRole("button").flatMap((button) => button.dataset.row ?? []);
const narrow = (is: boolean) => vi.spyOn(window, "matchMedia").mockReturnValue({ matches: is, addEventListener: () => {}, removeEventListener: () => {} } as unknown as MediaQueryList);

afterEach(() => vi.restoreAllMocks());

describe("RoomLightsPanel", () => {
  it("lists up to eight lights plainly, with a word for the one that is not well", () => {
    open(FEW);
    expect(rows()).toEqual(["all", "hue-0", "hue-1", "usb-s1"]);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Philips Hue/ })).toBeNull();
    expect(row(/^Desk/)).toHaveTextContent("lights:state.off");
    expect(row("Shelf")).toHaveTextContent(/^Shelf$/);
  });

  it("heads what has no place in the room whatever the number of lights", () => {
    open([...FEW, listed("light-hall", "Hall", "apart")]);
    expect(row(/^roomMap:view.list.unplaced/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Philips Hue/ })).toBeNull();
  });

  it("finds by name from the ninth light on, without case or the Turkish dots, and Esc clears that first", () => {
    const { close } = open(MANY);
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "ISIK" } });
    expect(rows()).toEqual(["all", "hue-8"]);
    fireEvent.change(field, { target: { value: "nothing" } });
    expect(screen.getByText("roomMap:view.list.none")).toBeInTheDocument();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(rows()).toHaveLength(12);
    expect(close).not.toHaveBeenCalled();
  });

  it("picks one, adds one with ⇧, and from two on by a tick alone", () => {
    const { picked } = open(FEW);
    fireEvent.click(row("Shelf"));
    expect(picked()).toEqual(["hue-0"]);
    expect(document.querySelector("[data-tick]")).toBeNull();
    fireEvent.click(row(/^Desk/), { shiftKey: true });
    expect(picked()).toEqual(["hue-0", "usb-s1"]);
    fireEvent.click(row("Işık tüpü").querySelector("[data-tick]")!);
    expect(picked()).toEqual(["hue-0", "usb-s1", "hue-1"]);
    fireEvent.click(row("Işık tüpü"));
    expect(picked()).toEqual(["hue-1"]);
  });

  it("picks a group by its head", () => {
    const { picked } = open(MANY);
    fireEvent.click(row(/^roomMap:view.list.strips/));
    expect(picked()).toEqual(["usb-s1"]);
    fireEvent.click(row(/^Philips Hue/), { shiftKey: true });
    expect(picked()).toHaveLength(10);
  });

  it("is one tab stop the arrows walk, and rings the light they are on", () => {
    const { hint } = open(FEW);
    act(() => row("roomMap:view.list.all").focus());
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(row("Shelf"));
    expect(hint).toHaveBeenLastCalledWith("hue-0");
    expect([row("Shelf").tabIndex, row("Işık tüpü").tabIndex]).toEqual([0, -1]);
    fireEvent.pointerEnter(row("Işık tüpü"));
    expect(hint).toHaveBeenLastCalledWith("hue-1");
    fireEvent.pointerLeave(row("Işık tüpü"));
    expect(hint).toHaveBeenLastCalledWith(null);
  });

  it("lets the ring go with the row it was on", () => {
    const { hint } = open(MANY);
    fireEvent.pointerEnter(row("Spot 3"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "isik" } });
    expect(hint).toHaveBeenLastCalledWith(null);
  });

  it("opened by a key, goes on from the row that is picked", () => {
    const first = render(<FocusHarness picked={[]} />);
    expect(document.activeElement).toBe(row("roomMap:view.list.all"));
    first.unmount();
    render(<FocusHarness picked={["hue-1"]} />);
    expect(document.activeElement).toBe(row("Işık tüpü"));
  });

  it("goes back to all of them at Esc, and closes at the next", () => {
    const { picked, close } = open(FEW);
    fireEvent.click(row("Shelf"));
    fireEvent.keyDown(row("Shelf"), { key: "Escape" });
    expect(picked()).toEqual([]);
    expect(document.activeElement).toBe(row("roomMap:view.list.all"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("switches and blinks the one that is picked, and says whom else the switch is for", () => {
    const [blink, onChange] = [vi.fn<() => void>(), vi.fn<(on: boolean) => void>()];
    open(FEW, { controlsOf: () => controls({ blink: { busy: false, blocked: null, failure: "why", onPress: blink }, turn: { on: true, busy: false, hint: "together", onChange } }) });
    expect(screen.queryByTestId("list-switch")).toBeNull();
    fireEvent.click(row("Shelf"));
    expect(screen.getByText("together")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("why");
    fireEvent.click(screen.getByTestId("list-switch"));
    expect(onChange).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByTestId("list-blink"));
    expect(blink).toHaveBeenCalledTimes(1);
  });

  it("sets where a lamp takes its colour from on the real screen, and offers it for no other", () => {
    const onPress = vi.fn<() => void>();
    open(FEW, { controlsOf: (one) => controls({ onScreen: one.group === "hue" ? { blocked: false, onPress } : null }) });
    fireEvent.click(row("Shelf"));
    fireEvent.click(screen.getByRole("button", { name: "hue:look.setWhere" }));
    expect(onPress).toHaveBeenCalledTimes(1);
    fireEvent.click(row(/Desk/));
    expect(screen.queryByTestId("list-on-screen")).toBeNull();
  });

  it("offers no blink that cannot work, and says why", () => {
    const blink = vi.fn<() => void>();
    open(FEW, { controlsOf: () => controls({ blink: { busy: false, blocked: "not there", failure: null, onPress: blink } }) });
    fireEvent.click(row("Shelf"));
    expect(screen.getByTestId("list-blink")).toHaveAttribute("title", "not there");
    fireEvent.click(screen.getByTestId("list-blink"));
    expect(blink).not.toHaveBeenCalled();
  });
});

describe("RoomLightsPanel in a small window", () => {
  it("has the light's controls in the list's place, and ‹ leads back with it still picked", () => {
    narrow(true);
    const { picked, pickElsewhere, hint } = open(FEW);
    act(() => row("Shelf").focus());
    fireEvent.click(row("Shelf"), { detail: 0 });
    expect(rows()).toEqual([]);
    expect(hint).toHaveBeenLastCalledWith(null);
    const back = row("roomMap:view.list.back");
    expect(document.activeElement).toBe(back);
    fireEvent.click(back, { detail: 0 });
    expect(picked()).toEqual(["hue-0"]);
    expect(document.activeElement).toBe(row("Shelf"));
    fireEvent.click(row("Shelf"));
    expect(rows()).toEqual([]);
    // Picked in the room, it is the same; several have the list.
    pickElsewhere(["hue-1"]);
    expect(within(screen.getByTestId("room-lights-panel")).getByText("Işık tüpü")).toBeInTheDocument();
    pickElsewhere(["hue-1", "hue-0"]);
    expect(rows()).toHaveLength(4);
  });
});
