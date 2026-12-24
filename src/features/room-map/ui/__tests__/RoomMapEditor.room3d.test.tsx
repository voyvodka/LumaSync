/** Edit's 3D stage on the editor's real state path: the room stands in as the props it is given. */
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RoomView3DProps } from "@/features/room-view/ui/RoomView3D";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { __resetEditStage } from "../RoomMapEditor";
import { __resetRoomViewFailure, RoomMapSurface } from "../RoomMapSurface";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn<() => Promise<null>>().mockResolvedValue(null) }));
vi.mock("@/features/device/state/localOutputsStore", () => ({
  useLocalOutputs: <S,>(select: (state: { snapshot: null; lastLoss: null }) => S) => select({ snapshot: null, lastLoss: null }),
}));
vi.mock("../../state/useRoomMapHueArea", () => ({
  useRoomMapHueArea: () => ({ hueAreaId: "area", hueBridgeConfigured: true, hueBridgeIp: "192.0.2.1" }),
}));
vi.mock("../../state/useHueLampFamilies", () => ({ useHueLampFamilies: () => new Map() }));
const live = vi.hoisted(() => ({ areaChannels: [], channelsStatus: null, isLoadingChannels: false, liveChannelIds: null, refreshChannels: () => {} }));
vi.mock("../../state/useRoomMapHueChannels", () => ({ useRoomMapHueChannels: () => live }));

const store = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    onSaved: () => () => {},
    load: () => Promise.resolve(store.state),
    update: async (fn: (current: Record<string, unknown>) => Record<string, unknown> | null) => {
      store.state = { ...store.state, ...fn(store.state) };
      return store.state;
    },
  },
}));

const room = vi.hoisted(() => ({ props: null as RoomView3DProps | null }));
vi.mock("@/features/room-view/ui/RoomView3DHost", () => ({
  ROOM_VIEW_3D_AVAILABLE: true,
  preloadRoomView3D: () => {},
  RoomView3DHost: (props: RoomView3DProps) => {
    room.props = props;
    return <div data-testid="room-view-3d" />;
  },
}));

const SOFA = { id: "sofa", type: "sofa" as const, x: 2, y: 2, width: 1, height: 1 };
const openEdit = async (roomMap: Partial<RoomMapConfig>) => {
  store.state = { roomMap: { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, ...roomMap }, roomMapShowHueZones: true };
  render(<RoomMapSurface />);
  await act(async () => {});
  await act(async () => screen.getByRole("radio", { name: "roomMap:face.edit" }).click());
};

afterEach(() => {
  __resetEditStage();
  __resetRoomViewFailure();
  vi.restoreAllMocks();
});

describe("RoomMapEditor in 3D — a room that stops", () => {
  it("shows the plan with one line, and Try again brings the 3D stage back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await openEdit({ furniture: [SOFA] });
    act(() => room.props!.onFail(new Error("WebGL context lost")));
    expect(screen.queryByTestId("room-view-3d")).toBeNull();
    expect(screen.getByText("roomMap:face.viewFailed")).toBeInTheDocument();

    act(() => screen.getByRole("button", { name: "roomMap:persistRetry" }).click());
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "roomMap:stage.room" })).toHaveAttribute("aria-checked", "true");
  });

  it("keeps the line closed once dismissed, with View still a way to try again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await openEdit({ furniture: [SOFA] });
    act(() => room.props!.onFail(new Error("no WebGL")));
    act(() => screen.getByRole("button", { name: "roomMap:hueZones.rejected.dismiss" }).click());
    // Folded away, and taken out of reach at once.
    expect(screen.queryByRole("button", { name: "roomMap:persistRetry" })).toBeNull();
    act(() => screen.getByRole("radio", { name: "roomMap:face.viewUnavailable" }).click());
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
  });
});
