import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { WallItem } from "../../../model/wallItems";
import type { CardTarget } from "../../dock/DockCard";
import { field, openMore, renderCard, ROOM, type } from "../../dock/__tests__/renderCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

const window_ = { id: "w", kind: "window" as const, x: 0, y: 2, width: 1.2, sillMeters: 0.9, heightMeters: 1.2 };

/** The card is a chunk of its own, so it comes a moment after it is asked for. */
async function show(item: WallItem = window_) {
  cleanup();
  const view = renderCard({ kind: item.kind, item } as CardTarget, { config: { ...ROOM, structures: [item] } });
  await screen.findByTestId("dock-card");
  return view;
}

/** The list hands its pick on once it has closed. */
function pick(testId: string, option: string) {
  fireEvent.click(screen.getByTestId(testId));
  fireEvent.click(screen.getByRole("option", { name: option }));
}

describe("WallItemCard — a window", () => {
  it("hangs curtains, and takes them down by storing nothing", async () => {
    const bare = await show();
    expect(screen.queryByRole("button", { name: /inspector\.toneLabel/ })).toBeNull();
    pick("window-curtains", "roomMap:wallItem.curtain.open");
    await waitFor(() => expect(bare.actions.onUpdateWallItem).toHaveBeenLastCalledWith(window_, { curtains: "open" }));
    const hung = { ...window_, curtains: "closed" as const };
    const { actions } = await show(hung);
    pick("window-curtains", "roomMap:wallItem.curtain.none");
    await waitFor(() => expect(actions.onUpdateWallItem).toHaveBeenLastCalledWith(hung, { curtains: undefined }));
  });

  it("offers their colour once they hang", async () => {
    const hung = { ...window_, curtains: "open" as const };
    const { actions } = await show(hung);
    fireEvent.click(screen.getByRole("button", { name: /inspector\.toneLabel/ }));
    fireEvent.click(screen.getByRole("radio", { name: "roomMap:furniture.tone.sage" }));
    expect(actions.onUpdateWallItem).toHaveBeenLastCalledWith(hung, { curtainTone: "sage" });
  });

  it("sizes it about its middle and sets how high it is, its top never over the ceiling", async () => {
    const { actions } = await show();
    type(field("roomMap:inspector.widthLabel"), "1.6");
    expect(actions.onUpdateWallItem).toHaveBeenLastCalledWith(window_, { x: 0, y: 2, width: 1.6 }, false);
    type(field("roomMap:wallItem.tall"), "1.6");
    expect(actions.onUpdateWallItem).toHaveBeenLastCalledWith(window_, { heightMeters: 1.6 }, false);
    expect(field("roomMap:wallItem.tall")).toHaveAttribute("aria-valuemax", "1.6");
    expect(field("roomMap:wallItem.sill")).toHaveAttribute("aria-valuemax", "1.3");
    type(field("roomMap:wallItem.sill"), "0");
    expect(actions.onUpdateWallItem).toHaveBeenLastCalledWith(window_, { sillMeters: 0 }, false);
  });

  it("makes it no wider than the wall has room beside the next one", async () => {
    cleanup();
    const next = { ...window_, id: "n", y: 3.4 };
    const { actions } = renderCard({ kind: "window", item: window_ } as CardTarget, { config: { ...ROOM, structures: [window_, next] } });
    await screen.findByTestId("dock-card");
    expect(field("roomMap:inspector.widthLabel")).toHaveAttribute("aria-valuemax", "2.7");
    type(field("roomMap:inspector.widthLabel"), "2.7");
    // From the corner to 10 cm before it.
    expect(actions.onUpdateWallItem).toHaveBeenLastCalledWith(window_, { x: 0, y: 1.35, width: 2.7 }, false);
  });

  it("is copied, deleted, renamed and locked as a picture is, and changed by nothing while it is locked", async () => {
    const { actions } = await show();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:contextMenu.duplicate" }));
    expect(actions.onDuplicate).toHaveBeenCalledWith("window-w");
    fireEvent.click(screen.getByRole("button", { name: "roomMap:objectPanel.delete" }));
    expect(actions.onDelete).toHaveBeenCalledWith("window-w");
    openMore();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:objectPanel.lock" }));
    expect(actions.onToggleLock).toHaveBeenCalledWith("window-w");
    const locked = await show({ ...window_, curtains: "open", locked: true });
    for (const name of ["roomMap:inspector.widthLabel", "roomMap:wallItem.tall", "roomMap:wallItem.sill"]) expect(field(name)).toBeDisabled();
    expect(screen.getByTestId("window-curtains")).toBeDisabled();
    expect(screen.getByRole("button", { name: /inspector\.toneLabel/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "roomMap:objectPanel.delete" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:objectPanel.unlock" }));
    expect(locked.actions.onToggleLock).toHaveBeenCalledWith("window-w");
  });
});

describe("WallItemCard — a door", () => {
  const door = { id: "d", kind: "door" as const, x: 2, y: 0, width: 0.9, heightMeters: 2, hinge: "left" as const, swing: "in" as const };

  it("sizes it up to its wall and the ceiling, and says which way it opens in one choice of four", async () => {
    const { actions } = await show(door);
    type(field("roomMap:inspector.widthLabel"), "1");
    expect(actions.onUpdateWallItem).toHaveBeenLastCalledWith(door, { x: 2, y: 0, width: 1 }, false);
    expect(field("roomMap:wallItem.tall")).toHaveAttribute("aria-valuemax", "2.5");
    expect(screen.queryByRole("spinbutton", { name: "roomMap:wallItem.sill" })).toBeNull();
    for (const [way, patch] of [["inRight", { swing: "in", hinge: "right" }], ["outLeft", { swing: "out", hinge: "left" }], ["outRight", { swing: "out", hinge: "right" }]] as const) {
      pick("door-opening", `roomMap:wallItem.openingWay.${way}`);
      await waitFor(() => expect(actions.onUpdateWallItem).toHaveBeenLastCalledWith(door, patch));
    }
    expect(screen.getByTestId("door-opening")).toHaveTextContent("roomMap:wallItem.openingWay.inLeft");
  });

  it("is copied, deleted and locked as a window is", async () => {
    const { actions } = await show(door);
    fireEvent.click(screen.getByRole("button", { name: "roomMap:contextMenu.duplicate" }));
    fireEvent.click(screen.getByRole("button", { name: "roomMap:objectPanel.delete" }));
    expect([actions.onDuplicate.mock.lastCall, actions.onDelete.mock.lastCall]).toEqual([["door-d"], ["door-d"]]);
    await show({ ...door, locked: true });
    expect(screen.getByTestId("door-opening")).toBeDisabled();
    expect(field("roomMap:inspector.widthLabel")).toBeDisabled();
  });
});

describe("WallItemCard — a picture", () => {
  const picture = { id: "p", kind: "picture" as const, x: 2, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 };

  it("offers its frames' colour, its size about its middle, a copy and the bin", async () => {
    const { actions } = await show(picture);
    fireEvent.click(screen.getByRole("button", { name: /inspector\.toneLabel/ }));
    fireEvent.click(screen.getByRole("radio", { name: "roomMap:furniture.tone.oak" }));
    expect(actions.onUpdateWallItem).toHaveBeenLastCalledWith(picture, { tone: "oak" });
    type(field("roomMap:wallItem.pictureTall"), "0.4");
    expect(actions.onUpdateWallItem).toHaveBeenLastCalledWith(picture, { heightMeters: 0.4, bottomMeters: 1.3 }, false);
    fireEvent.click(screen.getByRole("button", { name: "roomMap:contextMenu.duplicate" }));
    expect(actions.onDuplicate).toHaveBeenCalledWith("picture-p");
    fireEvent.click(screen.getByRole("button", { name: "roomMap:objectPanel.delete" }));
    expect(actions.onDelete).toHaveBeenCalledWith("picture-p");
  });

  it("changes nothing while it is locked", async () => {
    const { actions } = await show({ ...picture, locked: true });
    expect(field("roomMap:wallItem.pictureTall")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:objectPanel.unlock" }));
    expect(actions.onToggleLock).toHaveBeenCalledWith("picture-p");
  });
});
