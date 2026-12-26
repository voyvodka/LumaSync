import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as rosterModule from "@/features/device/model/usbStripRoster";
import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import type { StripTape } from "@/shared/contracts/strips";
import { stripRow } from "@/test/lights";
import { renderWithShellStores } from "@/test/shellProviders";

const pageProps = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("../CalibrationPage", () => ({
  CalibrationPage: (props: Record<string, unknown>) => {
    pageProps.current = props;
    return <p data-testid="calibration-page" />;
  },
}));
const syncStripCopy = vi.hoisted(() => vi.fn<typeof rosterModule.syncStripCopy>(async () => {}));
vi.mock("@/features/device/model/usbStripRoster", () => ({ syncStripCopy }));

import { CalibrationPanel } from "../CalibrationPanel";

type Save = (config: LedCalibrationConfig, tape: StripTape) => void;

const layout = (side: number) =>
  ({
    templateId: "monitor-27-16-9",
    counts: { top: side, right: side, bottom: side, left: side },
    bottomMissing: 0,
    cornerOwnership: "horizontal",
    visualPreset: "subtle",
    startAnchor: "top-start",
    direction: "cw",
    totalLeds: side * 4,
  }) as LedCalibrationConfig;
const SAVED = layout(15);
const OTHER = layout(10);
const strip = (id: string, layout: LedCalibrationConfig | null) => stripRow("lit", { id, address: `/dev/${id}`, layout });

async function renderPanel(target: Parameters<typeof CalibrationPanel>[0]["target"]) {
  const onBack = vi.fn<() => void>();
  renderWithShellStores(<CalibrationPanel target={target} onBack={onBack} />);
  await screen.findByTestId("calibration-page");
  return { onBack, props: () => pageProps.current! };
}

describe("CalibrationPanel", () => {
  beforeEach(() => {
    pageProps.current = null;
    syncStripCopy.mockClear();
  });

  it("lays out the strip it is open on: its own layout in, its count to the room map, and the way back", async () => {
    const { props, onBack } = await renderPanel({ strip: strip("a", SAVED), name: "Desk", primary: true, port: "/dev/a" });

    expect(props()).toMatchObject({ stripId: "a", initialConfig: SAVED, back: { label: "Desk" } });
    (props().onSaved as Save)(OTHER, {});
    expect(syncStripCopy).toHaveBeenCalledWith({ leds: 40, ledsPerMeter: undefined }, expect.objectContaining({ port: "/dev/a" }));
    (props().back as { onBack: () => void }).onBack();
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("hands the page the strip's own length, and the room the whole strip and not its layout", async () => {
    const tape = { leds: 180, ledsPerMeter: 60 };
    const { props } = await renderPanel({ strip: { ...strip("a", SAVED), tape }, name: "Desk", primary: true, port: "/dev/a" });
    expect(props().initialTape).toBe(tape);
    (props().onSaved as Save)(OTHER, tape);
    expect(syncStripCopy).toHaveBeenCalledWith({ leds: 180, ledsPerMeter: 60 }, expect.objectContaining({ port: "/dev/a" }));
  });

  it("does the same for one that is not the first", async () => {
    const { props } = await renderPanel({ strip: strip("b", OTHER), name: "Shelf", primary: false, port: "/dev/b" });

    expect(props()).toMatchObject({ stripId: "b", initialConfig: { totalLeds: 40 } });
    (props().onSaved as Save)(OTHER, {});
    expect(syncStripCopy).toHaveBeenCalledWith({ leds: 40, ledsPerMeter: undefined }, expect.objectContaining({ port: "/dev/b" }));
  });

  // It has no port, and must not rewrite the count of the first strip, whose the only drawing is.
  it("hands a WLED strip's count to the place that names it, and to no other", async () => {
    const { props } = await renderPanel({ strip: stripRow("lit", { id: "wall", brand: "wled" }), name: "WLED", primary: false, port: null });
    (props().onSaved as Save)(OTHER, {});
    expect(syncStripCopy).toHaveBeenCalledExactlyOnceWith({ leds: 40, ledsPerMeter: undefined }, { port: null, id: "wall", primary: false });
  });

  it("leaves the room map alone for one that is not the first and that nothing names", async () => {
    const { props } = await renderPanel({ strip: null, name: "WLED", primary: false, port: null });
    (props().onSaved as Save)(OTHER, {});
    expect(syncStripCopy).not.toHaveBeenCalled();
  });

  // No strip saved yet: the first layout makes one.
  it("with no strip yet, starts from nothing", async () => {
    const { props } = await renderPanel({ strip: null, name: "Devices", primary: true, port: null });
    expect(props()).toMatchObject({ stripId: undefined, initialConfig: undefined });
  });
});
