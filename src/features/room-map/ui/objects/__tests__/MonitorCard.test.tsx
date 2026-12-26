import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FurniturePlacement, RoomMapConfig, TvAnchorPlacement } from "@/shared/contracts/roomMap";

import { field, openMore, renderCard, ROOM, type } from "../../dock/__tests__/renderCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

const DESK: FurniturePlacement = { id: "d", type: "table", variant: "desk", x: 1.5, y: 0, width: 1.6, height: 0.7 };
const MONITOR: FurniturePlacement = { id: "m", type: "other", variant: "monitor", x: 2.4, y: 0.14, width: 0.598, height: 0.2, rotation: 200 };
const FOLLOWED: TvAnchorPlacement = { x: 1.7, y: 0.115, width: 0.598, height: 0.05, screenKind: "monitor" };

function show(item: FurniturePlacement = MONITOR, config: Partial<RoomMapConfig> = {}) {
  return renderCard({ kind: "furniture", item }, { config: { ...ROOM, furniture: [DESK, item], tvAnchor: FOLLOWED, ...config } }).actions;
}

function choose(picker: string, option: string) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${picker}: `) }));
  fireEvent.click(screen.getByRole("option", { name: option }));
  act(() => {
    vi.advanceTimersByTime(200);
  });
}

const last = (spy: ReturnType<typeof show>["onUpdateFurniture"]) => spy.mock.lastCall!.slice(0, 2);
const name = () => screen.getByRole<HTMLInputElement>("textbox", { name: "roomMap:inspector.furnitureNameLabel" });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("MonitorCard", () => {
  it("is sized as a screen is sold, keeps its diagonal in another shape, and turns", () => {
    const { onUpdateFurniture } = show();
    expect(field("roomMap:inspector.screenSizeLabel").value).toBe("27");
    type(field("roomMap:inspector.screenSizeLabel"), "32");
    expect(last(onUpdateFurniture)).toEqual(["m", { width: expect.closeTo(0.708, 3) }]);
    choose("roomMap:inspector.screenAspectLabel", "9:16");
    expect(last(onUpdateFurniture)).toEqual(["m", { width: expect.closeTo(0.336, 3), screenAspect: "9:16" }]);
    type(field("roomMap:inspector.furnitureRotationLabel"), "-10");
    expect(last(onUpdateFurniture)).toEqual(["m", { rotation: 350 }]);
  });

  it("says its height as the followed one does, its middle over the floor, and stores its upper edge over the desk", () => {
    const { onUpdateFurniture } = show();
    const height = field("roomMap:inspector.heightLabel");
    expect(height.placeholder).toBe("1.02");
    type(height, "1.2");
    expect(last(onUpdateFurniture)).toEqual(["m", { topMeters: expect.closeTo(1.2 - 0.755 + (0.598 * 9) / 32, 3) }]);
    cleanup();
    const set = show({ ...MONITOR, topMeters: 0.6 });
    type(field("roomMap:inspector.heightLabel"), "");
    expect(last(set.onUpdateFurniture)).toEqual(["m", { topMeters: undefined }]);
  });

  it("is called by its number until it is named", () => {
    show();
    expect(name().value).toBe("roomMap:furniture.variant.monitor");
    cleanup();
    show(MONITOR, { tvAnchor: { ...FOLLOWED, label: "roomMap:furniture.variant.monitor" } });
    expect(name().value).toBe("roomMap:furniture.variant.monitor 2");
    cleanup();
    show({ ...MONITOR, label: "Chat" });
    expect(name().value).toBe("Chat");
  });

  it("has the lights follow it by one press, and has no such button while they follow a TV", () => {
    const { onFollowMonitor } = show();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:inspector.followScreen" }));
    expect(onFollowMonitor).toHaveBeenCalledWith("m");
    cleanup();
    show(MONITOR, { tvAnchor: undefined });
    expect(screen.getByTestId("follow-monitor")).toBeInTheDocument();
    cleanup();
    show(MONITOR, { tvAnchor: { ...FOLLOWED, screenKind: "tv" } });
    expect(screen.queryByTestId("follow-monitor")).toBeNull();
  });

  it("offers no model, type, colour or depth: it is made nothing else", () => {
    show();
    openMore();
    for (const name of ["modelLabel", "furnitureTypeLabel", "toneLabel"]) expect(screen.queryByRole("button", { name: new RegExp(`^roomMap:inspector\\.${name}: `) })).toBeNull();
    expect(screen.queryByRole("spinbutton", { name: "roomMap:inspector.depthLabel" })).toBeNull();
  });

  it("stores another stand, the column as nothing, and says when an arm has no desk", () => {
    const { onUpdateFurniture } = show();
    openMore();
    fireEvent.click(screen.getByTestId("monitor-style"));
    fireEvent.click(screen.getByRole("button", { name: "roomMap:inspector.screenStyle.disc" }));
    expect(last(onUpdateFurniture)).toEqual(["m", { screenStyle: "disc" }]);
    cleanup();
    show({ ...MONITOR, screenStyle: "arm" }, { furniture: [{ ...MONITOR, screenStyle: "arm" }] });
    openMore();
    expect(screen.getByText("roomMap:inspector.screenStyleUnseen.desk")).toBeInTheDocument();
  });

  it("turns, is copied, deleted and locked as any piece is", () => {
    const actions = show();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:contextMenu.rotate" }));
    fireEvent.click(screen.getByRole("button", { name: "roomMap:contextMenu.duplicate" }));
    fireEvent.click(screen.getByRole("button", { name: "roomMap:objectPanel.delete" }));
    expect(actions.onRotate).toHaveBeenCalledOnce();
    expect(actions.onDuplicate).toHaveBeenCalledWith("furniture-m");
    expect(actions.onDelete).toHaveBeenCalledWith("furniture-m");
    cleanup();
    const locked = show({ ...MONITOR, locked: true });
    expect(field("roomMap:inspector.screenSizeLabel")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:objectPanel.unlock" }));
    expect(locked.onToggleLock).toHaveBeenCalledWith("furniture-m");
  });
});
