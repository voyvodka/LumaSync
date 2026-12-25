/** Blink in Edit, on the editor's real state path: the same command View asks, offered as View offers it. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";

import { lightsStore } from "@/features/lights/state/lightsStore";
import { lightsNow } from "@/test/lights";
import type { HueIdentify } from "../../state/useHueIdentify";
import type { useRoomMapHueChannels as realHueChannels } from "../../state/useRoomMapHueChannels";
import { layFlat } from "./flatHand";
import { __openFlatForTests, __preloadFacesForTests, RoomMapSurface } from "../RoomMapSurface";
import { fetchHueCards } from "../dock/DockCard";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn<() => Promise<null>>().mockResolvedValue(null) }));
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: async () => () => {} }));

const identify = vi.hoisted(() => ({ call: null as unknown as ReturnType<typeof vi.fn<HueIdentify["identify"]>>, failure: null as HueIdentify["failure"] }));
vi.mock("../../state/useHueIdentify", () => ({
  useHueIdentify: (): HueIdentify => ({ busyId: null, failure: identify.failure, identify: identify.call }),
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

const openOnLight = async () => {
  await act(async () => {
    __openFlatForTests();
    render(<RoomMapSurface />);
  });
  fireEvent.click(screen.getByRole("button", { name: "Shelf" }));
  return screen.getByTestId("dock-blink");
};

layFlat();

beforeAll(async () => {
  __preloadFacesForTests();
  await vi.dynamicImportSettled();
});

beforeEach(() => {
  lightsStore.ingest(lightsNow());
  identify.call = vi.fn<HueIdentify["identify"]>();
  identify.failure = null;
});

beforeAll(async () => void (await fetchHueCards()));

describe("RoomMapEditor — Blink", () => {
  it("blinks the picked light's own bulbs", async () => {
    fireEvent.click(await openOnLight());
    expect(identify.call).toHaveBeenCalledWith("hue-0", ["bulb-a", "bulb-b"]);
  });

  it("says over the dock why it did not, for as long as that light is picked", async () => {
    identify.failure = { id: "hue-0", code: "HUE_IDENTIFY_BLOCKED_STREAMING" };
    expect(await openOnLight()).not.toHaveAttribute("aria-disabled");
    expect(screen.getByText("hue:channelMap.identifyBlocked")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:dock.close" }));
    await waitFor(() => expect(screen.queryByText("hue:channelMap.identifyBlocked")).toBeNull());
  });
});
