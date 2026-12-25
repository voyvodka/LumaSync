import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import { stripRow } from "@/test/lights";
import { renderWithShellStores } from "@/test/shellProviders";

const pageProps = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("../CalibrationPage", () => ({
  CalibrationPage: (props: Record<string, unknown>) => {
    pageProps.current = props;
    return <p data-testid="calibration-page" />;
  },
}));
const syncStripLedCount = vi.hoisted(() => vi.fn<(total: number, port: string | null) => Promise<void>>(async () => {}));
vi.mock("@/features/device/model/usbStripRoster", () => ({ syncStripLedCount }));

import { CalibrationPanel } from "../CalibrationPanel";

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
    syncStripLedCount.mockClear();
  });

  it("lays out the strip it is open on: its own layout in, its count to the room map, and the way back", async () => {
    const { props, onBack } = await renderPanel({ strip: strip("a", SAVED), name: "Desk", primary: true, port: "/dev/a" });

    expect(props()).toMatchObject({ stripId: "a", initialConfig: SAVED, back: { label: "Desk" } });
    (props().onSaved as (cfg: LedCalibrationConfig) => void)(OTHER);
    expect(syncStripLedCount).toHaveBeenCalledWith(40, "/dev/a");
    (props().back as { onBack: () => void }).onBack();
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("does the same for one that is not the first", async () => {
    const { props } = await renderPanel({ strip: strip("b", OTHER), name: "Shelf", primary: false, port: "/dev/b" });

    expect(props()).toMatchObject({ stripId: "b", initialConfig: { totalLeds: 40 } });
    (props().onSaved as (cfg: LedCalibrationConfig) => void)(OTHER);
    expect(syncStripLedCount).toHaveBeenCalledWith(40, "/dev/b");
  });

  // The room map finds a strip by its port, else takes its only one — the primary's. A WLED strip
  // laid out from its own page has no port, and must not rewrite the USB strip's count.
  it("a strip with no port that is not the primary leaves the room map alone", async () => {
    const { props } = await renderPanel({ strip: stripRow("lit", { brand: "wled" }), name: "WLED", primary: false, port: null });
    (props().onSaved as (cfg: LedCalibrationConfig) => void)(OTHER);
    expect(syncStripLedCount).not.toHaveBeenCalled();
  });

  // No strip saved yet: the first layout makes one.
  it("with no strip yet, starts from nothing", async () => {
    const { props } = await renderPanel({ strip: null, name: "Devices", primary: true, port: null });
    expect(props()).toMatchObject({ stripId: undefined, initialConfig: undefined });
  });
});
