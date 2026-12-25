import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { connectionEvents, wledConnectionEvents } from "@/features/device/connectionEvents";
import type * as lightsApi from "@/features/lights/lightsApi";
import type { LightChoice } from "@/features/lights/state/useLightSwitches";
import { hueRow, lightsNow, stripRow } from "@/test/lights";

import { useConnectedStripOn } from "../useConnectedStripOn";

const { getLights } = vi.hoisted(() => ({ getLights: vi.fn<typeof lightsApi.getLights>() }));
vi.mock("@/features/lights/lightsApi", () => ({ getLights }));

const switchLights = () => vi.fn<(choice: LightChoice) => Promise<void>>(async () => {});
const settled = () => act(async () => {});

describe("useConnectedStripOn", () => {
  it.each([
    ["the strip", () => connectionEvents.emit({ portName: "COM4" }), "shelf"],
    ["the WLED device", () => wledConnectionEvents.emit({ ip: "10.0.0.5" }), "panel"],
  ])("switches %s on that the user connected, by its own id", async (_what, connect, id) => {
    const on = switchLights();
    renderHook(() => useConnectedStripOn(on));
    getLights.mockResolvedValue(
      lightsNow(
        stripRow("off", { id: "desk" }),
        stripRow("off", { id: "shelf", address: "COM4" }),
        stripRow("off", { id: "panel", brand: "wled", address: "10.0.0.5" }),
        hueRow("lit"),
      ),
    );
    connect();
    await settled();
    expect(on).toHaveBeenCalledExactlyOnceWith({ [id]: true });
  });

  it("leaves one that is on, and one that no light is on, alone", async () => {
    const on = switchLights();
    renderHook(() => useConnectedStripOn(on));
    getLights.mockResolvedValue(lightsNow(stripRow("lit", { id: "desk" })));
    connectionEvents.emit({ portName: "COM3" });
    // Its save failed.
    connectionEvents.emit({ portName: "COM9" });
    await settled();
    expect(on).not.toHaveBeenCalled();
  });
});
