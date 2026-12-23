/** Blink in Edit, on the editor's real state path: the same command View asks, offered as View offers it. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";

import type { HueIdentify } from "../../state/useHueIdentify";
import type { useRoomMapHueChannels as realHueChannels } from "../../state/useRoomMapHueChannels";
import { RoomMapSurface } from "../RoomMapSurface";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn<() => Promise<null>>().mockResolvedValue(null) }));
vi.mock("@/features/device/state/localOutputsStore", () => ({
  useLocalOutputs: <S,>(select: (state: { snapshot: null; lastLoss: null }) => S) => select({ snapshot: null, lastLoss: null }),
}));

const identify = vi.hoisted(() => ({ call: null as unknown as ReturnType<typeof vi.fn<HueIdentify["identify"]>> }));
vi.mock("../../state/useHueIdentify", () => ({
  useHueIdentify: (): HueIdentify => ({ busyId: null, failure: null, identify: identify.call }),
}));
vi.mock("../../state/useRoomMapHueArea", () => ({
  useRoomMapHueArea: () => ({ hueAreaId: "area", hueBridgeConfigured: true, hueBridgeIp: "192.0.2.1" }),
}));
vi.mock("../../state/useRoomMapHueChannels", () => ({
  useRoomMapHueChannels: (): ReturnType<typeof realHueChannels> => ({
    areaChannels: [{ index: 0, channelId: 4, lightIds: ["bulb-a", "bulb-b"], positionX: 0, positionY: 0, positionZ: 0, lightCount: 2, autoRegion: "center" }],
    channelsStatus: null,
    isLoadingChannels: false,
    liveChannelIds: new Set([4]),
    refreshChannels: () => {},
  }),
}));

const state = {
  roomMap: {
    ...DEFAULT_ROOM_MAP,
    // A map with lights alone opens on the templates.
    furniture: [{ id: "sofa", type: "sofa", x: 0, y: 0, width: 1, height: 1 }],
    hueChannels: [{ channelIndex: 0, channelId: 4, entertainmentAreaId: "area", x: 0, y: 0, z: 0, label: "Shelf" }],
  },
};
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: { onSaved: () => () => {}, load: () => Promise.resolve(state), save: () => Promise.resolve(), update: () => Promise.resolve(state) },
}));

const openOnLight = async (hueStreaming: boolean) => {
  await act(async () => {
    render(<RoomMapSurface view3dAvailable={false} hueStreaming={hueStreaming} />);
  });
  fireEvent.click(screen.getByRole("button", { name: "Shelf" }));
  return screen.getByTestId("dock-blink");
};

beforeEach(() => {
  identify.call = vi.fn<HueIdentify["identify"]>();
});

describe("RoomMapEditor — Blink", () => {
  it("blinks the picked light's own bulbs", async () => {
    fireEvent.click(await openOnLight(false));
    expect(identify.call).toHaveBeenCalledWith("hue-0", ["bulb-a", "bulb-b"]);
  });

  it("waits while Hue streams, as in View", async () => {
    const button = await openOnLight(true);
    expect(button).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button);
    expect(identify.call).not.toHaveBeenCalled();
  });
});
