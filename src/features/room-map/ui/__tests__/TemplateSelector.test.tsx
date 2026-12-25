import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import { ROOM_TEMPLATES } from "../../model/roomTemplates";
import { TemplateSelector } from "../TemplateSelector";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("TemplateSelector", () => {
  it("shows each template as its room drawn from above, and hands over the one picked", () => {
    const onSelect = vi.fn<(config: RoomMapConfig) => void>();
    render(<TemplateSelector onSelect={onSelect} />);

    const cards = screen.getAllByRole("button");
    expect(cards).toHaveLength(ROOM_TEMPLATES.length);
    for (const card of cards) expect(card.querySelector("svg")).not.toBeNull();
    // Reading and Tab order alike: the ready rooms, then the blank one in its own row.
    expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual(ROOM_TEMPLATES.map((template) => template.nameKey));
    expect(screen.queryByText(/📺|🖥|🏠|✏️/u)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "roomMap:templates.fullroom.name" }));
    const picked = onSelect.mock.calls[0]?.[0];
    expect(picked?.furniture.map((f) => f.type)).toEqual(["rug", "storage", "storage", "table", "sofa", "chair", "table", "plant", "plant"]);
    expect(picked?.tvAnchor).toBeDefined();
  });

  it("says what is in a room in its tooltip and to a screen reader, with its size, and not on the card", () => {
    render(<TemplateSelector onSelect={vi.fn<(config: RoomMapConfig) => void>()} />);
    const studio = screen.getByRole("button", { name: "roomMap:templates.studio.name" });
    expect(studio).toHaveAttribute("title", "roomMap:templates.studio.desc");
    expect(studio).toHaveAccessibleDescription("roomMap:templates.factsScreen roomMap:templates.studio.desc");
    expect(screen.getByText("roomMap:templates.studio.desc")).not.toBeVisible();
  });

  it("offers the blank room as a row that says what it is, with no size of its own", () => {
    const onSelect = vi.fn<(config: RoomMapConfig) => void>();
    render(<TemplateSelector onSelect={onSelect} />);
    const blank = screen.getByRole("button", { name: "roomMap:templates.empty.name" });
    expect(screen.getByText("roomMap:templates.empty.desc")).toBeVisible();
    expect(blank).toHaveAccessibleDescription("roomMap:templates.empty.desc");
    expect(blank).not.toHaveTextContent("roomMap:templates.facts");
    fireEvent.click(blank);
    expect(onSelect.mock.calls[0]?.[0].laidOut).toEqual({ template: "empty" });
  });

  it("takes the keys on the first card when asked to", () => {
    render(<TemplateSelector onSelect={vi.fn<(config: RoomMapConfig) => void>()} focusOnMount />);
    expect(screen.getByRole("button", { name: "roomMap:templates.tv55.name" })).toHaveFocus();
  });
});
