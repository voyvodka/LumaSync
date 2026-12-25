import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import type { SerialFirmwareInfo } from "@/shared/contracts/device";
import { FIRMWARE_PIXEL_LAYOUT, FIRMWARE_PROFILE } from "@/shared/contracts/device";

import { createFirmwareProfileEventBus } from "../firmwareProfileEvents";
import { useAdvertisedFirmware } from "../useAdvertisedFirmware";

const RGBW: SerialFirmwareInfo = {
  version: "1.4",
  versionRaw: 0x0104,
  profile: FIRMWARE_PROFILE.LUMASYNC_V1,
  pixelLayout: FIRMWARE_PIXEL_LAYOUT.RGBW,
};

const NOTHING = { firmware: null, at: null };
let connected: { firmware: SerialFirmwareInfo | null; at: number | null } = NOTHING;
function connects(firmware: SerialFirmwareInfo | null, at: number) {
  connected = { firmware, at };
}

function mount() {
  const bus = createFirmwareProfileEventBus();
  const view = renderHook(() => useAdvertisedFirmware("COM3", connected, bus));
  return { view, bus };
}

describe("useAdvertisedFirmware", () => {
  beforeEach(() => {
    connected = NOTHING;
  });

  // Whoever connected it: the connect Rust makes at launch announces nothing to the window.
  it("reads what the connect was answered with", () => {
    connects(RGBW, 1);
    const { view } = mount();

    expect(view.result.current).toEqual({
      profile: FIRMWARE_PROFILE.LUMASYNC_V1,
      pixelLayout: FIRMWARE_PIXEL_LAYOUT.RGBW,
    });
  });

  it("knows nothing of a strip that stayed silent", () => {
    connects(null, 1);
    expect(mount().view.result.current).toEqual({ profile: undefined, pixelLayout: undefined });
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
    const unplugged = renderHook(() => useAdvertisedFirmware("COM4", NOTHING, bus));

    act(() => bus.emit({ portName: "COM5", advertisedFirmwareProfile: FIRMWARE_PROFILE.ADALIGHT, advertisedPixelLayout: undefined }));

    expect(view.result.current.profile).toBe(FIRMWARE_PROFILE.LUMASYNC_V1);
    expect(unplugged.result.current.profile).toBeUndefined();
  });
});
