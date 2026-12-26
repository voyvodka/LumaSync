import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import { type FurniturePlacement, type RoomMapConfig, stripRunLength, type TvAnchorPlacement, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { LedStrip } from "@/shared/contracts/strips";

import { refitRetapedStrip } from "../../../model/stripFit";
import { withStripTapes } from "../../../model/stripTapes";
import { stickStripToWall } from "../../../model/stripWall";
import type { UsbStripConnectionStatus } from "../../../state/useUsbStripStatus";
import { cardActions, field, lightNow, NAMES, openMore, renderCard, ROOM, type } from "../../dock/__tests__/renderCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

const strip: UsbStripPlacement = { stripId: "s", startX: 1, startY: 0, endX: 3, endY: 0, ledCount: 60 };
const show = (
  over: Partial<UsbStripPlacement> = {},
  { status = "unknown", port = null, off = false, config = {}, stripPoint = null }: { status?: UsbStripConnectionStatus; port?: string | null; off?: boolean; config?: Partial<RoomMapConfig>; stripPoint?: number | null } = {},
) => {
  const one = { ...strip, ...over };
  return renderCard({ kind: "usb", strip: one }, { config: { ...ROOM, usbStrips: [one], ...config }, stripPoint, stripStatus: () => ({ ...lightNow(status, port), off }) });
};
const main = (name: string) => screen.queryByRole("button", { name });

describe("UsbStripCard — behind the screen", () => {
  const tv = { x: 1, y: 0, width: 2, height: 0.1 };
  const layout: LedCalibrationConfig = { counts: { top: 34, right: 18, bottom: 34, left: 18 }, bottomMissing: 0, cornerOwnership: "horizontal", visualPreset: "subtle", startAnchor: "top-start", direction: "cw", totalLeds: 104 };
  const saved = (over: Partial<LedStrip> = {}): LedStrip[] => [{ id: "own", enabled: true, transport: { kind: "serial", portName: "COM3" }, hardware: {}, layout, ...over }];
  const behind = (over: Partial<UsbStripPlacement> = {}, screenOver: Partial<TvAnchorPlacement> = {}, savedStrips = saved()) => {
    const one = { ...strip, portName: "COM3", ...over };
    return renderCard({ kind: "usb", strip: one }, { config: { ...ROOM, tvAnchor: { ...tv, ...screenOver }, usbStrips: [one] }, savedStrips, stripStatus: () => lightNow("connected", "COM3") });
  };

  it("shows its shape and says what it is, with LED Setup as its one button", () => {
    const { actions, unmount } = behind();
    expect(screen.getByTestId("strip-thumb").querySelectorAll("line")).toHaveLength(4);
    expect(screen.getByTestId("dock-card-name").textContent).toBe('roomMap:inspector.usbLeds {"count":104}');
    expect(screen.getByText("roomMap:inspector.usbBehind.tv · COM3")).toBeInTheDocument();
    // LED Setup's total is the count: the field here changed a copy no light and no drawing reads.
    expect(screen.queryByRole("spinbutton")).toBeNull();
    fireEvent.click(main("roomMap:inspector.usbLedSetup")!);
    // The saved strip's own id: the placement's can name another one.
    expect(actions.onOpenLedSetup).toHaveBeenCalledWith("own");
    unmount();
    behind({ ledsPerMeter: 60 }, { screenKind: "monitor" });
    expect(screen.getByTestId("dock-card-name").textContent).toBe('roomMap:inspector.usbLedsLength {"count":104,"metres":"1.73"}');
    expect(screen.getByText("roomMap:inspector.usbBehind.monitor · COM3")).toBeInTheDocument();
  });

  it("says the strip's own LEDs, length and what is left over, whatever its place's copy says, and draws that", () => {
    behind({ ledCount: 9, ledsPerMeter: 30 }, { screenKind: "monitor" }, saved({ tape: { leds: 180, ledsPerMeter: 60 } }));
    expect(screen.getByTestId("dock-card-name").textContent).toBe('roomMap:inspector.usbLedsLength {"count":180,"metres":"3.0"}');
    expect(screen.getByText('roomMap:inspector.usbBehind.monitor · roomMap:inspector.usbSpare {"count":76} · COM3')).toBeInTheDocument();
    expect(screen.getByTestId("strip-thumb").querySelectorAll("[data-spare]")).toHaveLength(3);
    openMore();
    expect(screen.queryByRole("spinbutton")).toBeNull();
  });

  it("asks for LED Setup first while the strip has no layout, and draws no shape for it", () => {
    const { actions } = behind({}, {}, saved({ layout: undefined }));
    expect(screen.queryByTestId("strip-thumb")).toBeNull();
    fireEvent.click(main("roomMap:inspector.usbLedSetup")!);
    expect(actions.onOpenLedSetup).toHaveBeenCalledWith("own");
  });

  it("lets the user say it is not behind the screen, and put one near a bare screen there", () => {
    const { actions, unmount } = behind();
    openMore();
    fireEvent.click(screen.getByText("roomMap:inspector.usbNotBehind"));
    expect(actions.onUpdateTvAnchor).toHaveBeenLastCalledWith({ backlightStripId: null });
    unmount();
    const bare = behind({}, { backlightStripId: null });
    expect(screen.queryByTestId("strip-thumb")).toBeNull();
    openMore();
    fireEvent.click(screen.getByText("roomMap:inspector.usbPutBehind"));
    expect(bare.actions.onUpdateTvAnchor).toHaveBeenLastCalledWith({ backlightStripId: "s" });
    bare.unmount();
    // Across the room, or with the screen locked, it is not offered.
    behind({ startY: 3, endY: 3 }, { backlightStripId: null });
    openMore();
    expect(screen.queryByText("roomMap:inspector.usbPutBehind")).toBeNull();
    cleanup();
    behind({}, { locked: true });
    openMore();
    expect(screen.queryByText("roomMap:inspector.usbNotBehind")).toBeNull();
  });
});

describe("UsbStripCard — a strip that is a saved one, away from the screen", () => {
  const layout: LedCalibrationConfig = { counts: { top: 34, right: 18, bottom: 34, left: 18 }, bottomMissing: 0, cornerOwnership: "horizontal", visualPreset: "subtle", startAnchor: "top-start", direction: "cw", totalLeds: 104 };
  const saved: LedStrip = { id: "own", enabled: true, transport: { kind: "serial", portName: "COM3" }, hardware: {}, layout, tape: { ledsPerMeter: 60 } };
  const placed = { ...strip, portName: "COM3", ledCount: 9 };
  const card = (over: Partial<UsbStripPlacement>, savedStrips: LedStrip[], others: UsbStripPlacement[] = []) => {
    const one = { ...placed, ...over };
    return renderCard({ kind: "usb", strip: one }, { config: { ...ROOM, usbStrips: [one, ...others] }, savedStrips, stripStatus: () => lightNow("connected", "COM3") });
  };
  const fields = () => [screen.queryByRole("spinbutton", { name: "roomMap:inspector.usbLedCountLabel" }), screen.queryByRole("spinbutton", { name: "roomMap:inspector.usbDensityLabel" })].filter(Boolean).length;

  it("says its LEDs and length as text, with LED Setup beside them", () => {
    const { actions } = card({}, [saved]);
    expect(screen.getByTestId("dock-card-name").textContent).toContain('roomMap:inspector.usbLedsLength {"count":104,"metres":"1.73"}');
    expect(fields()).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: /usbLedSetup/ }));
    expect(actions.onOpenLedSetup).toHaveBeenCalledWith("own");
  });

  it("goes by its light's name, with its LEDs and length under it", () => {
    const one = { ...placed };
    renderCard({ kind: "usb", strip: one }, { config: { ...ROOM, usbStrips: [one] }, savedStrips: [saved], stripStatus: () => lightNow("connected", "COM3"), names: { ...NAMES, lightOf: () => "Shelf" } });
    expect(screen.getByTestId("dock-card-name").textContent).toBe("Shelf");
    expect(screen.getByTitle(/usbLedsLength|COM3/).textContent).toContain('roomMap:inspector.usbLedsLength {"count":104,"metres":"1.73"}');
  });

  it("keeps both fields for one that is drawn, one whose port no saved strip has, and two on one port", () => {
    for (const [over, strips, others] of [
      [{ portName: undefined }, [saved], []],
      [{ portName: "COM9" }, [saved], []],
      [{}, [saved], [{ ...placed, stripId: "other" }]],
    ] as [Partial<UsbStripPlacement>, LedStrip[], UsbStripPlacement[]][]) {
      const view = card(over, strips, others);
      expect(fields()).toBe(2);
      expect(field("roomMap:inspector.usbLedCountLabel").value).toBe("9");
      expect(screen.queryByRole("button", { name: /usbLedSetup/ })).toBeNull();
      view.unmount();
    }
  });

  // Its LEDs and its density are laid over what the room has of it. Written with its place they became the room's,
  // and the strip was fitted anew for a density nobody typed.
  it("is laid on its wall and fitted by its place alone", () => {
    const away = { ...placed, startY: 0.2, endY: 0.2 };
    const seen = withStripTapes({ ...ROOM, usbStrips: [away] }, [saved]).usbStrips[0]!;
    expect(seen).toMatchObject({ ledCount: 104, ledsPerMeter: 60 });
    const place = ["startX", "startY", "endX", "endY", "mountHeightMeters", "corners"].sort();
    const written = (press: () => void) => {
      const { actions, unmount } = card(seen, [saved]);
      press();
      const patch = actions.onUpdateUsbStrip.mock.lastCall![1];
      unmount();
      expect(Object.keys(patch).sort()).toEqual(place);
      const after = { ...away, ...patch };
      expect(refitRetapedStrip(away, after, ROOM)).toBe(after);
      return stripRunLength(after);
    };
    expect(written(() => fireEvent.click(main("roomMap:inspector.usbStickToWall")!))).toBeCloseTo(2);
    const fit = () => {
      openMore();
      fireEvent.click(screen.getByText(/usbFitLength/));
    };
    expect(written(fit)).toBeCloseTo(104 / 60, 2);
  });
});

describe("UsbStripCard", () => {
  it("offers a height, except to the screen's backlight", () => {
    // Behind the screen it is the screen's backlight, at the screen's height.
    const backlight = show({}, { config: { tvAnchor: { x: 1.4, y: 0, width: 1.2, height: 0.1, backlightStripId: "s" } } });
    expect(screen.queryByRole("spinbutton", { name: "roomMap:inspector.heightLabel" })).toBeNull();
    backlight.unmount();
    const { actions } = show({ mountHeightMeters: 1.2 });
    const height = field("roomMap:inspector.heightLabel");
    expect(height.value).toBe("1.20");
    type(height, "2.1");
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { mountHeightMeters: 2.1 }, false);
    type(height, "");
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { mountHeightMeters: null }, undefined);
  });

  it("shows the height it runs at with none of its own as a placeholder, not a value", () => {
    show();
    expect(field("roomMap:inspector.heightLabel").value).toBe("");
    expect(Number(field("roomMap:inspector.heightLabel").placeholder)).toBeGreaterThan(0);
  });

  it("takes the tape's LEDs per metre, and clearing it forgets the density", () => {
    const { actions, unmount } = show();
    type(field("roomMap:inspector.usbDensityLabel"), "60");
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { ledsPerMeter: 60 }, false);
    unmount();
    const second = show({ ledsPerMeter: 60 });
    type(field("roomMap:inspector.usbDensityLabel"), "");
    expect(second.actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { ledsPerMeter: null }, false);
  });

  it("offers to fit the drawn run to the length its LEDs make", () => {
    const { actions } = show({ ledsPerMeter: 60, ledCount: 90 });
    openMore();
    fireEvent.click(screen.getByText('roomMap:inspector.usbFitLength {"metres":"1.50"}'));
    expect(actions.onUpdateUsbStrip).toHaveBeenCalledTimes(1);
  });

  it("asks to be laid on its wall first, and its connection once it is there", () => {
    const { actions, unmount } = show({ startY: 0.2, endY: 0.2 });
    fireEvent.click(main("roomMap:inspector.usbStickToWall")!);
    expect(actions.onUpdateUsbStrip.mock.lastCall?.[1]).toMatchObject({ startY: expect.any(Number) });
    openMore();
    expect(screen.getByText("roomMap:inspector.usbConnect")).toBeInTheDocument();
    unmount();
    const laid = stickStripToWall(strip, ROOM) ?? {};
    const stuck = show(laid);
    expect(main("roomMap:inspector.usbStickToWall")).toBeNull();
    fireEvent.click(main("roomMap:inspector.usbConnect")!);
    expect(stuck.actions.onManageUsb).toHaveBeenCalledTimes(1);
    stuck.unmount();
    show({ ...laid, portName: "COM3" }, { status: "connected", port: "COM3" });
    expect(main("roomMap:inspector.usbManage")).toBeInTheDocument();
  });

  // Its page has the switch and no Connect any more.
  it("leads to the page of a strip that is off without asking for a connection", () => {
    const laid = stickStripToWall(strip, ROOM) ?? {};
    const { unmount } = show({ ...laid, portName: "COM3" }, { status: "disconnected", port: "COM3" });
    expect(main("roomMap:inspector.usbConnect")!.className).toMatch(/accent/);
    unmount();
    show({ ...laid, portName: "COM3" }, { status: "disconnected", port: "COM3", off: true });
    expect(main("roomMap:inspector.usbConnect")).toBeNull();
    expect(main("roomMap:inspector.usbManage")!.className).not.toMatch(/accent/);
  });

  it("moves the strip by its start point, keeping the other axis", () => {
    const { actions } = show();
    openMore();
    type(field("roomMap:inspector.xLabel"), "1.5");
    expect(actions.onMoveObject).toHaveBeenLastCalledWith("usb-s", 1.5, 0, false);
    type(field("roomMap:inspector.yLabel"), "0.4");
    expect(actions.onMoveObject).toHaveBeenLastCalledWith("usb-s", 1, 0.4, false);
  });

  it("takes a whole LED count and puts back one out of range", () => {
    const { actions } = show();
    type(field("roomMap:inspector.usbLedCountLabel"), "72.4");
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { ledCount: 72 }, false);
    type(field("roomMap:inspector.usbLedCountLabel"), "5000");
    expect(actions.onUpdateUsbStrip).toHaveBeenCalledTimes(1);
  });

  it("holds the numbers and the delete while the strip is locked", () => {
    show({ locked: true });
    expect(field("roomMap:inspector.usbLedCountLabel")).toBeDisabled();
    expect(screen.getByRole("button", { name: "roomMap:objectPanel.delete" })).toBeDisabled();
    openMore();
    expect(field("roomMap:inspector.xLabel")).toBeDisabled();
    expect(screen.queryByText("roomMap:inspector.usbAddCorner")).toBeNull();
  });

  it("says nothing about the port before the first snapshot, then the state and the port", () => {
    const { unmount } = show();
    expect(screen.queryByText(/usbConnectedFallback|usbConnectionDisconnected|usbNoPort/)).toBeNull();
    unmount();
    show({ portName: "COM3" }, { status: "connected", port: "COM3" });
    expect(screen.getByText("lights:state.lit · COM3")).toBeInTheDocument();
  });

  it("says of one whose LEDs are not set up what Lights says of it", () => {
    const one = { ...strip, portName: "COM3" };
    renderCard({ kind: "usb", strip: one }, { config: { ...ROOM, usbStrips: [one] }, stripStatus: () => ({ ...lightNow("connected", "COM3"), away: true, word: "lights:state.noLeds" }) });
    expect(screen.getByText("lights:state.noLeds")).toBeInTheDocument();
    expect(screen.queryByText(/usbConnectedFallback/)).toBeNull();
  });

  it("duplicates, deletes and closes from its row", () => {
    const { actions, onClose } = show();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:contextMenu.duplicate" }));
    fireEvent.click(screen.getByRole("button", { name: "roomMap:objectPanel.delete" }));
    fireEvent.click(screen.getByRole("button", { name: "roomMap:dock.close" }));
    expect(actions.onDuplicate).toHaveBeenCalledWith("usb-s");
    expect(actions.onDelete).toHaveBeenCalledWith("usb-s");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("bends and straightens the strip, offering each only when it applies", () => {
    const { actions, unmount } = show();
    openMore();
    const sheet = within(screen.getByRole("dialog"));
    expect(sheet.queryByText("roomMap:inspector.usbStraighten")).toBeNull();
    fireEvent.click(sheet.getByText("roomMap:inspector.usbAddCorner"));
    expect(actions.onUpdateUsbStrip.mock.lastCall?.[1].corners).toHaveLength(1);
    unmount();
    const bent = show({ corners: [{ x: 2, y: 1 }] });
    openMore();
    fireEvent.click(screen.getByText("roomMap:inspector.usbStraighten"));
    expect(bent.actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { corners: null }, undefined);
  });

  it("offers no way to Devices where there is none", () => {
    renderCard({ kind: "usb", strip }, { config: { ...ROOM, usbStrips: [strip] }, actions: { ...cardActions(), onManageUsb: undefined } });
    expect(main("roomMap:inspector.usbConnect")).toBeNull();
  });
});

describe("UsbStripCard — one press round a piece", () => {
  const desk: FurniturePlacement = { id: "t", type: "table", variant: "desk", x: 1, y: 1, width: 1.6, height: 0.75 };
  const door = { id: "d", kind: "door" as const, x: 2, y: 0, width: 0.9, heightMeters: 2.05, hinge: "left" as const, swing: "in" as const };
  const offers = () => screen.queryAllByText(/usbAround/).map((e) => e.textContent);

  it("offers the piece it lies at first, and the wall and its connection under More", () => {
    const { actions } = show({ startX: 1, startY: 2, endX: 2.6, endY: 2, portName: "COM3" }, { status: "connected", port: "COM3", config: { furniture: [desk] } });
    openMore();
    expect(offers()).toEqual(["roomMap:inspector.usbAround.desk"]);
    expect(screen.getByText("roomMap:inspector.usbStickToWall")).toBeInTheDocument();
    expect(screen.getByText("roomMap:inspector.usbManage")).toBeInTheDocument();
    fireEvent.click(main("roomMap:inspector.usbAround.desk")!);
    expect(actions.onUpdateUsbStrip).toHaveBeenCalledTimes(1);
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { startX: 0.99, startY: 1.01, corners: [{ x: 0.99, y: 1.76 }, { x: 2.61, y: 1.76 }], endX: 2.61, endY: 1.01, mountHeightMeters: 0.74 }, undefined);
  });

  it("goes round a door with a height for each point", () => {
    const { actions } = show({ startY: 0.2, endY: 0.2 }, { config: { structures: [door] } });
    fireEvent.click(main("roomMap:inspector.usbAround.door")!);
    expect(actions.onUpdateUsbStrip.mock.lastCall?.[1]).toMatchObject({ mountHeightMeters: 0, rises: [2.115, 2.115, 0] });
  });

  // Where the wall's own offer would be, not in place of the connection for as long as the strip lies there.
  it("leaves the main button to the connection on a strip that is on its wall already, and takes it once connected", () => {
    const { unmount } = show({ startY: 0.01, endY: 0.01, portName: "COM3" }, { status: "disconnected", port: "COM3", config: { structures: [door] } });
    expect(main("roomMap:inspector.usbConnect")).not.toBeNull();
    expect(offers()).toEqual([]);
    openMore();
    expect(offers()).toEqual(["roomMap:inspector.usbAround.door"]);
    unmount();
    show({ startY: 0.01, endY: 0.01, portName: "COM3" }, { status: "connected", port: "COM3", config: { structures: [door] } });
    expect(main("roomMap:inspector.usbAround.door")).not.toBeNull();
  });

  it("waits under More for a strip already shaped, and is gone for one laid so", () => {
    const { unmount } = show({ startX: 1, startY: 2, endX: 2.6, endY: 2, corners: [{ x: 2, y: 2.2 }] }, { config: { furniture: [desk] } });
    expect(main("roomMap:inspector.usbAddCorner")).not.toBeNull();
    expect(offers()).toEqual([]);
    openMore();
    expect(offers()).toEqual(["roomMap:inspector.usbAround.desk"]);
    unmount();
    show({ startX: 0.99, startY: 1.01, corners: [{ x: 0.99, y: 1.76 }, { x: 2.61, y: 1.76 }], endX: 2.61, endY: 1.01, mountHeightMeters: 0.74 }, { config: { furniture: [desk] } });
    openMore();
    expect(offers()).toEqual([]);
  });

  it("is the main button again for one laid round another piece and carried here, its next corner under More", () => {
    const other: FurniturePlacement = { ...desk, id: "u", x: 3.2, y: 2.8 };
    // As laid round the first, 2.1 m right and 1.7 m down of it.
    const at = { startX: 3.09, startY: 2.71, corners: [{ x: 3.09, y: 3.46 }, { x: 4.71, y: 3.46 }], endX: 4.71, endY: 2.71, mountHeightMeters: 0.74 };
    const { actions } = show(at, { config: { furniture: [desk, other] } });
    expect(main("roomMap:inspector.usbAround.desk")).not.toBeNull();
    openMore();
    expect(offers()).toEqual(["roomMap:inspector.usbAround.desk"]);
    expect(screen.getByRole("button", { name: "roomMap:inspector.usbAddCorner" })).toHaveAttribute("data-more-row");
    expect(screen.getByRole("button", { name: "roomMap:inspector.usbConnect" })).toHaveAttribute("data-more-row");
    fireEvent.click(main("roomMap:inspector.usbAround.desk")!);
    expect(actions.onUpdateUsbStrip.mock.lastCall?.[1]).toMatchObject({ startX: 3.19, startY: 2.81, endX: 4.81, endY: 2.81 });
  });

  it("offers a locked strip and the screen's light nothing", () => {
    const at = { startX: 1, startY: 2, endX: 2.6, endY: 2 };
    const { unmount } = show({ ...at, locked: true }, { config: { furniture: [desk] } });
    openMore();
    expect(offers()).toEqual([]);
    unmount();
    show(at, { config: { furniture: [desk], tvAnchor: { x: 1, y: 2, width: 1.6, height: 0.1, backlightStripId: "s" } } });
    openMore();
    expect(offers()).toEqual([]);
  });
});

describe("UsbStripCard — a height for each point", () => {
  const door: Partial<UsbStripPlacement> = { startX: 2, startY: 0.01, corners: [{ x: 2, y: 0.01 }, { x: 3, y: 0.01 }], endX: 3, endY: 0.01, mountHeightMeters: 0, rises: [2.1, 2.1, 0], ledCount: 156, ledsPerMeter: 30 };

  it("sets the picked corner's height and leaves the others where they were", () => {
    const { actions, unmount } = show(door, { stripPoint: 1 });
    expect(screen.queryByRole("spinbutton", { name: "roomMap:inspector.heightLabel" })).toBeNull();
    const height = field("roomMap:inspector.usbCornerHeightLabel");
    expect(height.value).toBe("2.10");
    type(height, "1.8");
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { mountHeightMeters: 0, rises: [1.8, 2.1, 0] }, false);
    unmount();
    // The first bend writes the height it had been drawn at, the skirting here.
    const level = show({}, { stripPoint: 1 });
    const end = field("roomMap:inspector.usbEndHeightLabel");
    expect(end.value).toBe("0.08");
    type(end, "1.08");
    expect(level.actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { mountHeightMeters: 0.08, rises: [1] }, false);
  });

  it("lifts the whole strip with no point picked, only as far as it stays in the room", () => {
    const { actions } = show(door);
    const height = field("roomMap:inspector.heightLabel");
    expect(height.value).toBe("0.00");
    type(height, "0.3");
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { mountHeightMeters: 0.3 }, false);
    const slider = screen.getByRole("slider") as HTMLInputElement;
    expect([slider.min, slider.max]).toEqual(["0", "0.388"]);
  });

  it("tells the start from the end, and takes a point no higher than it is drawn", () => {
    const { actions, unmount } = show(door, { stripPoint: 0 });
    expect(field("roomMap:inspector.usbStartHeightLabel").value).toBe("0.00");
    expect(screen.queryByRole("spinbutton", { name: "roomMap:inspector.usbEndHeightLabel" })).toBeNull();
    unmount();
    const end = show(door, { stripPoint: 3 });
    type(field("roomMap:inspector.usbEndHeightLabel"), "2.5");
    expect(end.actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { mountHeightMeters: 0, rises: [2.1, 2.1, 2.488] }, false);
    expect(actions.onUpdateUsbStrip).not.toHaveBeenCalled();
  });

  it("keeps the height a strip had none of its own for, as a field takes one end off the wall", () => {
    const { actions } = show({ startY: 0.01, endY: 0.01 }, { stripPoint: 1 });
    openMore();
    type(field("roomMap:inspector.yLabel"), "2");
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { endX: 3, endY: 2, mountHeightMeters: 0.08 }, false);
  });

  it("places the picked point by its own two fields, inside the room, and the strip by its start with none", () => {
    const { actions, unmount } = show(door, { stripPoint: 2 });
    openMore();
    expect([field("roomMap:inspector.xLabel").value, field("roomMap:inspector.yLabel").value]).toEqual(["3.00", "0.01"]);
    type(field("roomMap:inspector.xLabel"), "3.12");
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { corners: [{ x: 2, y: 0.01 }, { x: 3.12, y: 0.01 }] }, false);
    type(field("roomMap:inspector.yLabel"), "9");
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { corners: [{ x: 2, y: 0.01 }, { x: 3, y: 4 }] }, false);
    expect(actions.onMoveObject).not.toHaveBeenCalled();
    unmount();
    const start = show(door, { stripPoint: 0 });
    openMore();
    type(field("roomMap:inspector.xLabel"), "1.9");
    expect(start.actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { startX: 1.9, startY: 0.01 }, false);
    start.unmount();
    const whole = show(door);
    openMore();
    type(field("roomMap:inspector.xLabel"), "1.9");
    expect(whole.actions.onMoveObject).toHaveBeenLastCalledWith("usb-s", 1.9, 0.01, false);
  });

  it("goes on from the picked end: it becomes the corner and the new end is taken hold of", () => {
    const { actions } = show({ ...door, rises: [2.1, 2.1, 1] }, { stripPoint: 3 });
    fireEvent.click(main("roomMap:inspector.usbAddCorner")!);
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { corners: [{ x: 2, y: 0.01 }, { x: 3, y: 0.01 }, { x: 3, y: 0.01 }], rises: [2.1, 2.1, 1, 1], endX: 3.3, endY: 0.01 }, undefined);
    expect(actions.onPickStripPoint).toHaveBeenLastCalledWith("s", 4, 4);
  });

  it("takes the next corner from its button, and picks it; a picked corner can go", () => {
    const { actions, unmount } = show(door, { status: "connected", port: "COM3" });
    fireEvent.click(main("roomMap:inspector.usbAddCorner")!);
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { corners: [{ x: 2, y: 0.01 }, { x: 2, y: 0.01 }, { x: 3, y: 0.01 }], rises: [1.05, 2.1, 2.1, 0] }, undefined);
    expect(actions.onPickStripPoint).toHaveBeenLastCalledWith("s", 1, 4);
    openMore();
    expect(screen.getByText("roomMap:inspector.usbManage")).toBeInTheDocument();
    expect(screen.queryByText("roomMap:inspector.usbRemoveCorner")).toBeNull();
    unmount();
    const picked = show(door, { stripPoint: 2 });
    openMore();
    fireEvent.click(screen.getByText("roomMap:inspector.usbRemoveCorner"));
    expect(picked.actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { corners: [{ x: 2, y: 0.01 }], rises: [2.1, 0] }, undefined);
    picked.unmount();
    show(door, { stripPoint: 3 });
    openMore();
    expect(screen.queryByText("roomMap:inspector.usbRemoveCorner")).toBeNull();
  });

  it("says its length, and how much of the drawn run the tape misses or has over", () => {
    const fits = show(door);
    expect(screen.getByTestId("dock-card-name").textContent).toContain('roomMap:inspector.usbLedsLength {"count":156,"metres":"5.2"}');
    expect(screen.queryByText(/usbTape/)).toBeNull();
    fits.unmount();
    const short = show({ ...door, ledCount: 150 });
    expect(screen.getByText('roomMap:inspector.usbTapeShort {"metres":"0.20"}')).toBeInTheDocument();
    openMore();
    expect(screen.getByText('roomMap:inspector.usbTapeShortNote {"run":"5.20","metres":"0.20"}')).toBeInTheDocument();
    fireEvent.click(screen.getByText('roomMap:inspector.usbFitLength {"metres":"5.00"}'));
    expect(short.actions.onUpdateUsbStrip.mock.lastCall?.[1]).toMatchObject({ rises: [2.1, 2.1, 0.2] });
    short.unmount();
    // Down to the floor already: there is nowhere for the end to go.
    show({ ...door, ledCount: 180 });
    expect(screen.getByText('roomMap:inspector.usbTapeOver {"metres":"0.80"}')).toBeInTheDocument();
    openMore();
    expect(screen.queryByText(/usbFitLength/)).toBeNull();
  });

  it("says no metres while the density is not known", () => {
    show({ ...door, ledsPerMeter: null, ledCount: 90 });
    expect(screen.getByTestId("dock-card-name").textContent).toBe('roomMap:objectPanel.ledLabel {"count":"90"}');
    expect(screen.queryByText(/usbTape/)).toBeNull();
  });

  it("offers a locked strip no height, corner or fit", () => {
    show({ ...door, locked: true, ledCount: 150 }, { stripPoint: 1 });
    expect(field("roomMap:inspector.usbCornerHeightLabel")).toBeDisabled();
    openMore();
    for (const key of ["usbAddCorner", "usbRemoveCorner", "usbStraighten", "usbFitLength"]) expect(screen.queryByText(new RegExp(key))).toBeNull();
  });
});

describe("UsbStripCard — round a pole", () => {
  const tape = { ledCount: 180, ledsPerMeter: 60, startX: 1, startY: 2, endX: 4, endY: 2 };
  const pole = { ...tape, endX: 1, wrap: { diameterMeters: 0.1, turns: 6 } };
  const words = () => screen.getAllByRole("button").map((b) => b.textContent);

  it("is wound from under More, its corners and heights cleared, and not behind the screen or locked", () => {
    const { actions, unmount } = show({ ...tape, corners: [{ x: 2, y: 2 }], rises: [0, 1] });
    expect(main("roomMap:inspector.usbWind")).toBeNull();
    openMore();
    fireEvent.click(screen.getByText("roomMap:inspector.usbWind"));
    expect(actions.onUpdateUsbStrip).toHaveBeenCalledWith("s", { startX: 2.5, startY: 2, endX: 2.5, endY: 2, corners: null, rises: null, wrap: { diameterMeters: 0.1, turns: 8 } }, undefined);
    unmount();
    const locked = show({ ...tape, locked: true });
    openMore();
    expect(screen.queryByText("roomMap:inspector.usbWind")).toBeNull();
    locked.unmount();
    show({ ...tape, startX: 1, endX: 3, startY: 0, endY: 0, portName: "COM3", ledsPerMeter: undefined }, { config: { tvAnchor: { x: 1, y: 0, width: 2, height: 0.1 } } });
    openMore();
    expect(screen.queryByText("roomMap:inspector.usbWind")).toBeNull();
  });

  it("has the pole's size and the turns, held to what the tape allows, and no corner, wall or fit", () => {
    const { actions } = show(pole);
    expect(field("roomMap:inspector.usbPoleSizeLabel")).toHaveValue("10");
    expect(field("roomMap:inspector.usbTurnsLabel")).toHaveValue("6.0");
    expect(field("roomMap:inspector.usbStartHeightLabel")).toBeInTheDocument();
    expect(screen.queryByRole("spinbutton", { name: "roomMap:inspector.usbClimbLabel" })).toBeNull();
    type(field("roomMap:inspector.usbPoleSizeLabel"), "12");
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { wrap: { diameterMeters: 0.12, turns: 6 } }, false);
    type(field("roomMap:inspector.usbTurnsLabel"), "6.5");
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { wrap: { diameterMeters: 0.1, turns: 6.5 } }, false);
    // 3 m goes round 10 cm no more than 9.5 times, and under 2.5 m no less than 5.4.
    for (const outside of ["9.6", "5.3"]) type(field("roomMap:inspector.usbTurnsLabel"), outside);
    expect(actions.onUpdateUsbStrip).toHaveBeenCalledTimes(2);
    openMore();
    for (const gone of ["usbAddCorner", "usbStickToWall", "usbStraighten", "usbWind", "usbFitLength"]) expect(words().some((w) => w?.includes(`${gone}`))).toBe(false);
    fireEvent.click(screen.getByText("roomMap:inspector.usbUnwind"));
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { startX: 1, startY: 0.5, endX: 1, endY: 3.5, corners: null, rises: null, wrap: null }, undefined);
  });

  it("asks how high it goes only where the tape's length is not known", () => {
    const { actions } = show({ ...pole, ledsPerMeter: null, wrap: { diameterMeters: 0.1, turns: 5, lengthMeters: 1.974 } });
    expect(field("roomMap:inspector.usbClimbLabel")).toHaveValue("1.20");
    type(field("roomMap:inspector.usbClimbLabel"), "1.8");
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { wrap: { diameterMeters: 0.1, turns: 5, lengthMeters: expect.closeTo(Math.hypot(1.8, 0.5 * Math.PI), 4) } }, false);
  });

  // Without it the strip had no length at all, and jumped to the height a loose one is drawn at.
  it("keeps the tape's length with the pole when its density is cleared", () => {
    const { actions } = show(pole);
    openMore();
    type(field("roomMap:inspector.usbDensityLabel"), "");
    expect(actions.onUpdateUsbStrip).toHaveBeenLastCalledWith("s", { ledsPerMeter: null, wrap: { ...pole.wrap, lengthMeters: 3 } }, false);
  });

  it("says it is round a column in place of a size", () => {
    show(pole, { config: { structures: [{ id: "c", kind: "column", x: 1, y: 2, width: 0.4, depth: 0.4 }] } });
    expect(screen.queryByRole("spinbutton", { name: "roomMap:inspector.usbPoleSizeLabel" })).toBeNull();
    expect(screen.getByText("roomMap:inspector.usbRoundColumn")).toBeInTheDocument();
    expect(field("roomMap:inspector.usbTurnsLabel")).toBeInTheDocument();
  });

  it("says what is over of a tape the room is too low for, and is not offered to the screen", () => {
    show({ ...pole, ledCount: 1000, ledsPerMeter: 20, wrap: { diameterMeters: 0.05, turns: 100 } }, { config: { tvAnchor: { x: 0.5, y: 2, width: 1, height: 0.1, backlightStripId: null } } });
    expect(screen.getByText(/usbTapeOver /)).toBeInTheDocument();
    openMore();
    expect(screen.queryByText("roomMap:inspector.usbPutBehind")).toBeNull();
  });
});
