import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LocalOutputsSnapshot, SerialFirmwareInfo } from "@/shared/contracts/device";
import { FIRMWARE_PIXEL_LAYOUT, FIRMWARE_PROFILE } from "@/shared/contracts/device";

const held = vi.hoisted(() => ({ snapshot: null as LocalOutputsSnapshot | null }));
vi.mock("../state/localOutputsStore", () => ({
  useLocalOutputs: <S,>(select: (state: { snapshot: LocalOutputsSnapshot | null }) => S) => select(held),
}));

import { createFirmwareProfileEventBus } from "../firmwareProfileEvents";
import { useAdvertisedFirmware } from "../useAdvertisedFirmware";

const RGBW: SerialFirmwareInfo = {
  version: "1.4",
  versionRaw: 0x0104,
  profile: FIRMWARE_PROFILE.LUMASYNC_V1,
  pixelLayout: FIRMWARE_PIXEL_LAYOUT.RGBW,
};

function connects(firmware: SerialFirmwareInfo | null, updatedAtUnixMs: number) {
  held.snapshot = {
    revision: updatedAtUnixMs,
    outputs: [
      {
        kind: "serial",
        portName: "COM3",
        connected: true,
        status: { code: "CONNECT_OK", message: "", details: null },
        firmware,
        updatedAtUnixMs,
      },
    ],
    driven: { kind: "serial", portName: "COM3" },
  wledRestore: null,
  };
}

function mount() {
  const bus = createFirmwareProfileEventBus();
  const view = renderHook(() => useAdvertisedFirmware("COM3", bus));
  return { view, bus };
}

describe("useAdvertisedFirmware", () => {
  beforeEach(() => {
    held.snapshot = null;
  });

  // Whoever connected it: the connect Rust makes at launch announces nothing to the window.
  it("reads what the connect was answered with from the registry", () => {
    connects(RGBW, 1);
    const { view } = mount();

    expect(view.result.current).toEqual({
      profile: FIRMWARE_PROFILE.LUMASYNC_V1,
      pixelLayout: FIRMWARE_PIXEL_LAYOUT.RGBW,
    });
  });

  it("knows nothing of a strip that stayed silent, or of another port", () => {
    connects(null, 1);
    expect(mount().view.result.current).toEqual({ profile: undefined, pixelLayout: undefined });

    connects(RGBW, 2);
    const other = renderHook(() => useAdvertisedFirmware("COM4", createFirmwareProfileEventBus()));
    expect(other.result.current.profile).toBeUndefined();
  });

  it("takes a health check's answer over the connect's, until the next connect", () => {
    connects(RGBW, 1);
    const { view, bus } = mount();

    act(() => bus.emit({ portName: "COM3", advertisedFirmwareProfile: FIRMWARE_PROFILE.ADALIGHT, advertisedPixelLayout: undefined }));
    expect(view.result.current).toEqual({ profile: FIRMWARE_PROFILE.ADALIGHT, pixelLayout: undefined });

    connects(RGBW, 2);
    view.rerender();
    expect(view.result.current.profile).toBe(FIRMWARE_PROFILE.LUMASYNC_V1);
  });

  // Every strip's page is mounted at once and hears the same bus.
  it("leaves another port's health check to that port, connected or not", () => {
    connects(RGBW, 1);
    const { view, bus } = mount();
    const unplugged = renderHook(() => useAdvertisedFirmware("COM4", bus));

    act(() => bus.emit({ portName: "COM5", advertisedFirmwareProfile: FIRMWARE_PROFILE.ADALIGHT, advertisedPixelLayout: undefined }));

    expect(view.result.current.profile).toBe(FIRMWARE_PROFILE.LUMASYNC_V1);
    expect(unplugged.result.current.profile).toBeUndefined();
  });
});
