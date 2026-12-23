import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import type { TvAnchorPlacement, UsbStripPlacement } from "@/shared/contracts/roomMap";

import type { ViewLight } from "../../../model/viewLights";
import type { HueIdentify } from "../../../state/useHueIdentify";
import type { StripBlink } from "../../../state/useStripBlink";
import type { UsbStripConnectionStatus } from "../../../state/useUsbStripStatus";
import { RoomViewDock } from "../RoomViewDock";
import { ViewLightRow } from "../ViewLightRow";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

const light = (over: Partial<ViewLight> & Pick<ViewLight, "id" | "kind" | "name">): ViewLight => ({
  glow: null,
  zone: null,
  family: null,
  lightCount: null,
  lightIds: [],
  ghost: false,
  unmatched: false,
  stripId: null,
  ...over,
});

const LIGHTS: ViewLight[] = [
  light({ id: "hue-0", kind: "hue", name: "Shelf", family: "floorLamp", lightIds: ["l-a"], zone: { name: "Sofa", colour: "red" } }),
  light({ id: "hue-1", kind: "hue", name: "Gone", ghost: true }),
  light({ id: "usb-s1", kind: "usb", name: "LED 60", stripId: "s1" }),
  light({ id: "tv", kind: "tv", name: "TV" }),
];
const STRIPS: UsbStripPlacement[] = [{ stripId: "s1", startX: 0, startY: 0, endX: 1, endY: 0, ledCount: 60, portName: "COM3" }];
// Its middle is the strip's: the strip is its backlight.
const TV: TvAnchorPlacement = { x: 0, y: -0.05, width: 1, height: 0.1 };

const stripBlink = (over: Partial<StripBlink> = {}): StripBlink => ({
  busyId: null,
  failure: null,
  blink: vi.fn<StripBlink["blink"]>(async () => {}),
  ...over,
});

const identify = (over: Partial<HueIdentify> = {}): HueIdentify => ({
  busyId: null,
  failure: null,
  identify: vi.fn<HueIdentify["identify"]>(),
  ...over,
});

/** The dock over a selection it shares with "the room": `pick` stands for a click there. */
function Harness({
  initial = null,
  pickRef,
  focusStage = vi.fn<() => void>(),
  onEdit = vi.fn<(id: string) => void>(),
  hueIdentify = identify(),
  canIdentify = true,
  hueStreaming = false,
  blink = stripBlink(),
  strip = "connected",
  tv = TV,
  level = 0.8,
}: {
  initial?: string | null;
  pickRef?: { current: (id: string | null) => void };
  focusStage?: () => void;
  onEdit?: (id: string) => void;
  hueIdentify?: HueIdentify;
  canIdentify?: boolean;
  hueStreaming?: boolean;
  blink?: StripBlink;
  strip?: UsbStripConnectionStatus;
  tv?: TvAnchorPlacement | null;
  level?: number | null;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(initial);
  if (pickRef) pickRef.current = setSelectedId;
  return (
    <RoomViewDock
      lights={LIGHTS}
      hue={null}
      selected={LIGHTS.find((l) => l.id === selectedId) ?? null}
      strips={STRIPS}
      tv={tv}
      stripStatus={() => ({ status: strip, port: "COM3" })}
      hueBridgeStatus="connected"
      identify={hueIdentify}
      blink={blink}
      level={level}
      canIdentify={canIdentify}
      hueStreaming={hueStreaming}
      onSelect={setSelectedId}
      onBack={() => setSelectedId(null)}
      onEdit={onEdit}
      onFocusStage={focusStage}
    />
  );
}

const announced = () => screen.getAllByRole("status").find((element) => element.classList.contains("sr-only"))?.textContent;
const chip = (id: string) => screen.getByTestId(`view-light-${id}`);
const liveButton = (testId: string) =>
  screen.getAllByTestId(testId).find((element) => !element.closest("[inert]")) as HTMLElement;

describe("RoomViewDock", () => {
  it("lists the Hue lights, then the strip and the screen, in one row, named with their facts", () => {
    render(<Harness />);
    expect(chip("hue-0").getAttribute("aria-label")).toBe("Shelf, Sofa · roomMap:view.family.floorLamp");
    expect(chip("hue-1").getAttribute("aria-label")).toContain("roomMap:inspector.hueGhostShort");
    expect(chip("usb-s1").parentElement).toBe(chip("tv").parentElement);
    expect(chip("hue-0").parentElement).toBe(chip("tv").parentElement);
    expect(chip("hue-1").compareDocumentPosition(chip("usb-s1")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("is one tab stop the arrows walk", () => {
    render(<Harness />);
    expect(chip("hue-0").tabIndex).toBe(0);
    expect(chip("hue-1").tabIndex).toBe(-1);
    act(() => chip("hue-0").focus());
    fireEvent.keyDown(chip("hue-0"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(chip("hue-1"));
    fireEvent.keyDown(chip("hue-1"), { key: "End" });
    expect(document.activeElement).toBe(chip("tv"));
  });

  it("opens the card on a keyboard pick and lands on its back button; Esc goes back to the same chip", () => {
    render(<Harness />);
    act(() => chip("hue-0").focus());
    fireEvent.click(chip("hue-0"), { detail: 0 });
    expect(screen.getAllByTestId("dock-card-name").some((e) => e.textContent === "Shelf")).toBe(true);
    expect(document.activeElement).toBe(liveButton("view-card-back"));
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(document.activeElement).toBe(chip("hue-0"));
  });

  it("hands the keys back to the room when the card is left by pointer", () => {
    const focusStage = vi.fn<() => void>();
    render(<Harness initial="hue-0" focusStage={focusStage} />);
    fireEvent.click(liveButton("view-card-back"), { detail: 1 });
    expect(focusStage).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(chip("hue-0"));
  });

  it("shows another lamp's card in place, without a page swap, and announces it", () => {
    const pickRef = { current: (_id: string | null) => {} };
    render(<Harness initial="hue-0" pickRef={pickRef} />);
    act(() => pickRef.current("tv"));
    expect(screen.getAllByTestId("dock-card-name").map((e) => e.textContent)).toEqual(["TV"]);
    expect(announced()).toBe('roomMap:view.selected {"name":"TV"}');
  });

  it("says why identify is not there for a light the bridge never matched", () => {
    render(<Harness initial="hue-1" />);
    expect(liveButton("dock-blink").getAttribute("title")).toBe("roomMap:inspector.hueGhostShort");
  });

  it("hands the keys back to the room after a pointer pick", () => {
    const focusStage = vi.fn<() => void>();
    render(<Harness focusStage={focusStage} />);
    fireEvent.click(chip("tv"), { detail: 1 });
    expect(focusStage).toHaveBeenCalledTimes(1);
  });

  it("announces a light picked in the room and leaves focus alone", () => {
    const pickRef = { current: (_id: string | null) => {} };
    const focusStage = vi.fn<() => void>();
    render(<Harness pickRef={pickRef} focusStage={focusStage} />);
    act(() => pickRef.current("hue-0"));
    expect(announced()).toBe('roomMap:view.selected {"name":"Shelf"}');
    expect(focusStage).not.toHaveBeenCalled();
  });

  it("identifies a Hue light's own lights, and offers nothing that cannot work", () => {
    const hueIdentify = identify();
    const { unmount } = render(<Harness initial="hue-0" hueIdentify={hueIdentify} />);
    fireEvent.click(liveButton("dock-blink"));
    expect(hueIdentify.identify).toHaveBeenCalledWith("hue-0", ["l-a"]);
    unmount();

    const none = identify();
    render(<Harness initial="hue-0" hueIdentify={none} canIdentify={false} />);
    const button = liveButton("dock-blink");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(none.identify).not.toHaveBeenCalled();
  });

  // It used to be offered while Hue streamed and then fail on the press.
  it("holds Blink while Hue streams and says why before the press", () => {
    const hueIdentify = identify();
    render(<Harness initial="hue-0" hueIdentify={hueIdentify} hueStreaming />);
    const button = liveButton("dock-blink");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("title")).toBe("hue:channelMap.identifyBlocked");
    fireEvent.click(button);
    expect(hueIdentify.identify).not.toHaveBeenCalled();
  });

  it("says why identify failed, and that a stream holds the lights", () => {
    render(<Harness initial="hue-0" hueIdentify={identify({ failure: { id: "hue-0", code: "HUE_IDENTIFY_BLOCKED_STREAMING" } })} />);
    expect(screen.getByText("hue:channelMap.identifyBlocked")).toBeTruthy();
  });

  it("shows a strip's port and a ghost's warning instead of facts", () => {
    const { unmount } = render(<Harness initial="usb-s1" />);
    expect(screen.getByText('roomMap:view.hover.on {"percent":80} · COM3')).toBeTruthy();
    unmount();
    render(<Harness initial="hue-1" />);
    expect(screen.getAllByText("roomMap:inspector.hueGhostShort").length).toBeGreaterThan(0);
  });

  it("says how each light reads now and how bright the room is, or that it is off", () => {
    const { unmount } = render(<Harness initial="hue-0" />);
    expect(screen.getByText('roomMap:view.hover.on {"percent":80} · Sofa · roomMap:view.family.floorLamp')).toBeTruthy();
    unmount();
    render(<Harness initial="tv" strip="disconnected" />);
    // What stops it comes first: a narrow card cuts the end.
    expect(screen.getByText("roomMap:inspector.usbConnectionDisconnected · roomMap:view.tvBacklight")).toBeTruthy();
  });

  it("blinks a strip, and a screen through its backlight, on the strip's port", () => {
    const blink = stripBlink();
    const { unmount } = render(<Harness initial="usb-s1" blink={blink} />);
    fireEvent.click(liveButton("dock-blink"));
    expect(blink.blink).toHaveBeenCalledWith("usb-s1", "COM3");
    unmount();
    render(<Harness initial="tv" blink={blink} />);
    fireEvent.click(liveButton("dock-blink"));
    expect(blink.blink).toHaveBeenLastCalledWith("tv", "COM3");
  });

  it("offers no blink for a strip offline or a screen with no backlight, and says why", () => {
    const blink = stripBlink();
    const { unmount } = render(<Harness initial="usb-s1" strip="disconnected" blink={blink} />);
    const offline = liveButton("dock-blink");
    expect(offline).toHaveAttribute("aria-disabled", "true");
    expect(offline.getAttribute("title")).toBe("roomMap:view.blinkOffline");
    fireEvent.click(offline);
    unmount();
    render(<Harness initial="tv" tv={{ ...TV, x: 3 }} blink={blink} />);
    expect(liveButton("dock-blink").getAttribute("title")).toBe("roomMap:view.blinkNoBacklight");
    fireEvent.click(liveButton("dock-blink"));
    expect(blink.blink).not.toHaveBeenCalled();
  });

  it("says why a blink did not reach the strip", () => {
    render(<Harness initial="usb-s1" blink={stripBlink({ failure: { id: "usb-s1", outcome: "notSent" } })} />);
    expect(screen.getByText("device:strip.flash.notSent")).toBeTruthy();
  });

  it("opens the plan on the light", () => {
    const onEdit = vi.fn<(id: string) => void>();
    render(<Harness initial="tv" onEdit={onEdit} />);
    fireEvent.click(screen.getByText("roomMap:view.edit"));
    expect(onEdit).toHaveBeenCalledWith("tv");
  });
});

describe("ViewLightRow — a room without Hue", () => {
  const row = (lights: ViewLight[]) => render(<ViewLightRow lights={lights} hue={null} onSelect={vi.fn<() => void>()} />);

  it("still lists what there is, and says where lights are added once there is nothing", () => {
    const { unmount } = row([LIGHTS[2]!, LIGHTS[3]!]);
    expect(chip("usb-s1")).toBeInTheDocument();
    expect(chip("tv")).toBeInTheDocument();
    unmount();
    row([]);
    expect(screen.getByText("roomMap:view.lights.empty")).toBeInTheDocument();
  });
});

describe("RoomViewDock — a house light", () => {
  const PENDANT = light({ id: "decor-dining", kind: "decor", name: "Pendant", family: "pendant" });
  const WITH_DECOR = [LIGHTS[0]!, PENDANT, ...LIGHTS.slice(2)];
  const dock = (selected: ViewLight | null, onDrive = vi.fn<(id: string, channelIndex: number) => void>()) => {
    render(
      <RoomViewDock
        lights={WITH_DECOR}
        hue={null}
        selected={selected}
        strips={STRIPS}
        tv={TV}
        stripStatus={() => ({ status: "connected", port: "COM3" })}
        hueBridgeStatus="connected"
        identify={identify()}
        blink={stripBlink()}
        level={0.8}
        canIdentify
        channels={[{ channelIndex: 2, x: 0, y: 0, z: 0 }]}
        onSelect={vi.fn<(id: string) => void>()}
        onBack={vi.fn<() => void>()}
        onEdit={vi.fn<(id: string) => void>()}
        onDrive={onDrive}
        onFocusStage={vi.fn<() => void>()}
      />,
    );
    return onDrive;
  };

  it("sits after the Hue lights and before the strips, as not driven", () => {
    dock(null);
    expect(chip("decor-dining").parentElement).toBe(chip("hue-0").parentElement);
    expect(chip("decor-dining").getAttribute("aria-label")).toContain("roomMap:inspector.decorNotDriven");
  });

  it("offers only a Hue light to take its place, and hands the pick on", () => {
    vi.useFakeTimers();
    const onDrive = dock(PENDANT);
    expect(screen.queryByTestId("dock-blink")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:inspector.decorDriveLabel" }));
    fireEvent.click(screen.getAllByRole("option")[0]!);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    vi.useRealTimers();
    expect(onDrive).toHaveBeenCalledWith("decor-dining", 2);
  });
});

describe("ViewLightRow — an effect's colours", () => {
  it("fills a lit light's disc with the palette, not their grey mean", () => {
    const fill = "conic-gradient(#ff0000, #0000ff, #ff0000)";
    render(<ViewLightRow lights={[LIGHTS[0]!]} hue={null} lit={{ colour: "#ff0000", brightness: 1, fill }} onSelect={vi.fn<() => void>()} />);
    const disc = screen.getByTestId("view-lights").querySelector("[data-lit] span[style]") as HTMLElement;
    expect(disc.style.background).toContain("conic-gradient");
  });
});
