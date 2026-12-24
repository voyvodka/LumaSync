import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ImageLayer } from "@/shared/contracts/roomMap";

import { field, openMore, renderCard, type } from "../../dock/__tests__/renderCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

const layer: ImageLayer = { id: "img", path: "/plan.png", label: "Plan", offsetX: 80, offsetY: 160, scale: 1 };
/** The card is a chunk of its own, so it comes a moment after it is asked for. */
const show = async (over: Partial<ImageLayer> = {}) => {
  const view = renderCard({ kind: "image", layer: { ...layer, ...over } });
  await screen.findByTestId("dock-card");
  return view;
};

describe("ImageLayerCard", () => {
  it("reads the canvas offset in metres and writes a typed metre back as canvas pixels", async () => {
    const { actions } = await show();
    openMore();
    expect(field("roomMap:inspector.xLabel").value).toBe("1.00");
    expect(field("roomMap:inspector.yLabel").value).toBe("2.00");
    type(field("roomMap:inspector.xLabel"), "0.5");
    expect(actions.onUpdateImageLayer).toHaveBeenLastCalledWith("img", { offsetX: 40 });
  });

  it("scales both sides together while the proportions are locked, keeping their ratio", async () => {
    const { actions } = await show({ scaleX: 2, scaleY: 1 });
    expect(screen.queryByRole("spinbutton", { name: "roomMap:inspector.imageScaleXLabel" })).toBeNull();
    type(field("roomMap:inspector.imageScaleLabel"), "4");
    expect(actions.onUpdateImageLayer).toHaveBeenLastCalledWith("img", { scaleX: 4, scaleY: 2 });
  });

  it("offers each side on its own once the proportions are unlocked", async () => {
    const { actions } = await show({ scaleX: 2, scaleY: 1, aspectLocked: false });
    type(field("roomMap:inspector.imageScaleYLabel"), "1.5");
    expect(actions.onUpdateImageLayer).toHaveBeenLastCalledWith("img", { scaleX: 2, scaleY: 1.5 });
  });

  it("toggles the proportions lock, and evens them out only when they differ", async () => {
    const { actions, unmount } = await show({ scaleX: 2, scaleY: 1 });
    openMore();
    const lock = screen.getByRole("button", { name: "roomMap:inspector.imageAspectLock" });
    expect(lock).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(lock);
    expect(actions.onUpdateImageLayer).toHaveBeenLastCalledWith("img", { aspectLocked: false });
    fireEvent.click(screen.getByRole("button", { name: "roomMap:inspector.imageAspectReset" }));
    expect(actions.onUpdateImageLayer).toHaveBeenLastCalledWith("img", { scaleX: 2, scaleY: 2 });
    unmount();
    await show({ scaleX: 1.5, scaleY: 1.5 });
    openMore();
    expect(screen.getByRole("button", { name: "roomMap:inspector.imageAspectReset" })).toBeDisabled();
  });

  it("holds position, scale and opacity while the layer is locked", async () => {
    await show({ locked: true });
    expect(field("roomMap:inspector.imageScaleLabel")).toBeDisabled();
    expect(field("roomMap:inspector.imageOpacityLabel")).toBeDisabled();
    openMore();
    expect(field("roomMap:inspector.xLabel")).toBeDisabled();
    expect(screen.getByRole("button", { name: "roomMap:inspector.imageAspectLock" })).toBeDisabled();
  });

  it("takes the opacity as a whole percentage", async () => {
    const { actions } = await show({ opacity: 40 });
    expect(field("roomMap:inspector.imageOpacityLabel").value).toBe("40");
    type(field("roomMap:inspector.imageOpacityLabel"), "65");
    expect(actions.onUpdateImageLayer).toHaveBeenLastCalledWith("img", { opacity: 65 });
  });
});
