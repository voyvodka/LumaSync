import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { RoomMapConfig, UsbStripPlacement } from "@/shared/contracts/roomMap";

import { stickStripToWall } from "../../../model/stripWall";
import type { UsbStripConnectionStatus } from "../../../state/useUsbStripStatus";
import { cardActions, field, openMore, renderCard, ROOM, type } from "../../dock/__tests__/renderCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

const strip: UsbStripPlacement = { stripId: "s", startX: 1, startY: 0, endX: 3, endY: 0, ledCount: 60 };
const show = (
  over: Partial<UsbStripPlacement> = {},
  { status = "unknown", port = null, config = {}, modelChoices = true }: { status?: UsbStripConnectionStatus; port?: string | null; config?: Partial<RoomMapConfig>; modelChoices?: boolean } = {},
) => {
  const one = { ...strip, ...over };
  return renderCard({ kind: "usb", strip: one }, { config: { ...ROOM, usbStrips: [one], ...config }, stripStatus: () => ({ status, port }), modelChoices });
};
const main = (name: string) => screen.queryByRole("button", { name });

describe("UsbStripCard", () => {
  it("offers a height only where the 3D room draws the strip by one", () => {
    const { unmount } = show({}, { modelChoices: false });
    expect(screen.queryByRole("spinbutton", { name: "roomMap:inspector.heightLabel" })).toBeNull();
    unmount();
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

  it("moves the strip by its start point, keeping the other axis", () => {
    const { actions } = show();
    openMore();
    type(field("roomMap:inspector.xLabel"), "1.5");
    expect(actions.onMoveObject).toHaveBeenLastCalledWith("usb-s", 1.5, 0);
    type(field("roomMap:inspector.yLabel"), "0.4");
    expect(actions.onMoveObject).toHaveBeenLastCalledWith("usb-s", 1, 0.4);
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
    expect(screen.getByText("roomMap:inspector.usbConnectedFallback · COM3")).toBeInTheDocument();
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
