import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { WallItem } from "../../../model/wallItems";
import type { CardTarget } from "../../dock/DockCard";
import { field, renderCard, ROOM, type } from "../../dock/__tests__/renderCard";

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

  it("offers nothing the room cannot do to a window", async () => {
    await show();
    expect(screen.queryByTestId("dock-more")).toBeNull();
    expect(screen.queryByRole("button", { name: "roomMap:objectPanel.delete" })).toBeNull();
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
