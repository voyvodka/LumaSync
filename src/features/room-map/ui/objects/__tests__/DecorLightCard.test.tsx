import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { LightStructure, RoomStructure } from "@/shared/contracts/roomMap";

import { fetchHouseCards } from "../../dock/DockCard";
import { cardActions, dragHeight, field, openMore, renderCard, ROOM, type } from "../../dock/__tests__/renderCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const pendant: LightStructure = { id: "dining", kind: "light", x: 1, y: 3, fixture: "pendant" };
const free = { channelIndex: 2, x: 0, y: 0, z: 0 };
const show = (light: LightStructure = pendant, over: Parameters<typeof renderCard>[1] = {}) =>
  renderCard({ kind: "decor", light }, { config: { ...ROOM, structures: [light] as RoomStructure[] }, channels: [free], ...over });
const slider = () => screen.getByRole("slider");
const stop = (title: string) => screen.getByRole("button", { name: title });

beforeAll(async () => void (await fetchHouseCards()));

describe("DecorLightCard", () => {
  it("offers a Hue light in the lamp's place as what to do next, and hands the pick on", () => {
    const { actions } = show();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:inspector.decorDriveLabel" }));
    fireEvent.click(screen.getAllByRole("option")[0]!);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(actions.onDriveDecorWithHue).toHaveBeenCalledWith("dining", 2);
  });

  it("is another lamp by the picture of that one", () => {
    const { actions } = show();
    fireEvent.click(screen.getByRole("button", { name: /^roomMap:inspector\.modelLabel: / }));
    const grid = within(screen.getByTestId("model-grid"));
    expect(grid.getByRole("button", { pressed: true })).toHaveAccessibleName("roomMap:view.family.pendant");
    for (const tile of grid.getAllByRole("button")) expect(tile.querySelector("img")?.getAttribute("src")).toContain("lampPictures/");
    fireEvent.click(grid.getByRole("button", { name: "roomMap:view.family.ceiling" }));
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(actions.onUpdateDecorLight).toHaveBeenCalledWith("dining", { fixture: "ceiling" });
  });

  it("offers no locked Hue light, and says so when none is free", () => {
    show(pendant, { channels: [{ ...free, locked: true }] });
    const none = screen.getByRole("button", { name: "roomMap:inspector.decorDriveNone" });
    expect(none).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(none);
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });

  it("is deleted from its card, but not while it is locked", () => {
    const { actions, unmount } = show();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:objectPanel.delete" }));
    expect(actions.onDelete).toHaveBeenCalledWith("decor-dining");
    unmount();
    show({ ...pendant, locked: true });
    expect(screen.getByRole("button", { name: "roomMap:objectPanel.delete" })).toBeDisabled();
  });

  it("asks to be unlocked while it is locked, and says so once", () => {
    const { actions } = show({ ...pendant, locked: true });
    fireEvent.click(screen.getByRole("button", { name: "roomMap:objectPanel.unlock" }));
    expect(actions.onToggleLock).toHaveBeenCalledWith("decor-dining");
    openMore();
    expect(screen.getAllByText("roomMap:objectPanel.unlock")).toHaveLength(1);
    expect(screen.queryByText("roomMap:objectPanel.lock")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  describe("its height", () => {
    it("hangs back where its fixture hangs from the button beside it, which reads as on once there", () => {
      const { actions, unmount } = show({ ...pendant, dropMeters: 0.3 });
      fireEvent.click(stop("roomMap:inspector.hueHang"));
      expect(actions.onDecorLightHeightChange).toHaveBeenCalledWith("dining", undefined);
      unmount();
      show();
      expect(screen.queryByRole("button", { name: "roomMap:inspector.hueHang" })).toBeNull();
      expect(screen.getByText("· roomMap:inspector.hueHung")).toBeInTheDocument();
    });

    it("is held in the room while dragged and saved once, when let go", () => {
      const onPreviewLightRise = vi.fn<(id: string, rise: number | null) => boolean>(() => true);
      // Hung at 1.75 m, as a pendant is in a 2.5 m room.
      const { actions } = show(pendant, { actions: { ...cardActions(), onPreviewLightRise } });
      dragHeight([1.4, 1.2]);
      expect(onPreviewLightRise).toHaveBeenLastCalledWith("decor-dining", expect.closeTo(-0.55, 6));
      expect(actions.onDecorLightHeightChange).not.toHaveBeenCalled();
      fireEvent.pointerUp(slider(), { pointerId: 1 });
      expect(actions.onDecorLightHeightChange).toHaveBeenCalledTimes(1);
      expect(actions.onDecorLightHeightChange).toHaveBeenCalledWith("dining", expect.closeTo(1.2, 6));
    });

    it("is taken to where it hangs by a drag that comes near, not by a typed number", () => {
      const { actions } = show({ ...pendant, dropMeters: 1.5 });
      dragHeight([1.73]);
      expect(actions.onDecorLightHeightChange).toHaveBeenLastCalledWith("dining", undefined, false);
      fireEvent.pointerUp(slider(), { pointerId: 1 });
      type(field("roomMap:inspector.heightLabel"), "1.73");
      expect(actions.onDecorLightHeightChange).toHaveBeenLastCalledWith("dining", 1.73, false);
      type(field("roomMap:inspector.heightLabel"), "1.76");
      expect(actions.onDecorLightHeightChange).toHaveBeenLastCalledWith("dining", 1.76, false);
    });

    it("is one change through a drag in the flat picture, which cannot hold it", () => {
      const { actions } = show({ ...pendant, dropMeters: 1.5 });
      dragHeight([1.2, 1.3, 1.4]);
      expect(actions.onDecorLightHeightChange.mock.calls.map(([, , held]) => held)).toEqual([false, true, true]);
    });

    it("saves a typed height at once even where a drag would be held", () => {
      const { actions } = show(pendant, { actions: { ...cardActions(), onPreviewLightRise: vi.fn<() => boolean>(() => true) } });
      type(field("roomMap:inspector.heightLabel"), "1.2");
      expect(actions.onDecorLightHeightChange).toHaveBeenCalledWith("dining", 1.2, false);
    });
  });

  it("moves by a typed place, under More", () => {
    const { actions } = show();
    openMore();
    type(field("roomMap:inspector.xLabel"), "2.5");
    expect(actions.onMoveObject).toHaveBeenCalledWith("decor-dining", 2.5, 3, false);
  });
});
