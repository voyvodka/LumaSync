import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Card, Field, MenuVerb } from "../card";
import { fieldRows, MoreMenu } from "../MoreMenu";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const number = (key: string, pair?: string): Field => ({ key, label: key, kind: "number", span: 2, rank: 3, pair, value: 1, onCommit: () => {} });
const verb = (key: string, more: Partial<MenuVerb> = {}): MenuVerb => ({ key, label: key, icon: <svg />, onPress: () => {}, ...more });
const show = (card: Partial<Card>) =>
  render(<MoreMenu card={{ id: "c", mark: null, name: "c", status: null, quick: [], more: [], verbs: [], moreVerbs: [], ...card }} extra={[]} stopToo={false} />);
const more = () => screen.getByTestId("dock-more");
const row = (name: string) => screen.getByRole("button", { name });
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });

describe("the fields under More", () => {
  const keys = (fields: Field[]) => fieldRows(fields).map((r) => r.map((f) => f.key).join("+"));

  it("stand two to a row, a pair side by side and an odd one in a row it fills", () => {
    expect(keys([number("model"), number("x", "place"), number("y", "place")])).toEqual(["model", "x+y"]);
    expect(keys([number("colour"), number("width", "size"), number("depth", "size"), number("angle"), number("type")])).toEqual(["colour+angle", "width+depth", "type"]);
    // Its other half is in the bar.
    expect(keys([number("depth", "size"), number("angle"), number("x", "place"), number("y", "place")])).toEqual(["depth+angle", "x+y"]);
  });
});

describe("the list under More", () => {
  it("says what is done to the piece first, then what leads elsewhere, then the lock", () => {
    show({ moreVerbs: [verb("lock", { group: "lock" }), verb("devices", { group: "away" }), verb("wall"), verb("fit")] });
    fireEvent.click(more(), { detail: 1 });
    const groups = [...screen.getByRole("dialog").querySelectorAll("[data-group]")].map((g) => [...g.querySelectorAll("button")].map((b) => b.textContent));
    expect(groups).toEqual([["wall", "fit"], ["devices"], ["lock"]]);
  });

  it("shows what is on by a check, as well as saying it", () => {
    show({ moreVerbs: [verb("ratio", { pressed: true }), verb("off", { pressed: false }), verb("plain")] });
    fireEvent.click(more(), { detail: 1 });
    expect(row("ratio")).toHaveAttribute("aria-pressed", "true");
    expect(row("ratio").querySelectorAll("svg")).toHaveLength(2);
    expect(row("off").querySelectorAll("svg")).toHaveLength(1);
    expect(row("plain")).not.toHaveAttribute("aria-pressed");
  });

  it("goes from row to row by the arrows, Home and End, past one that is off, and back to its button by Escape", () => {
    show({ more: [number("model")], moreVerbs: [verb("a"), verb("b", { disabled: true }), verb("c"), verb("lock", { group: "lock" })] });
    act(() => more().focus());
    fireEvent.click(more(), { detail: 0 });
    expect(row("a")).toHaveFocus();
    press("ArrowDown");
    expect(row("c")).toHaveFocus();
    press("End");
    expect(row("lock")).toHaveFocus();
    press("ArrowDown");
    expect(row("lock")).toHaveFocus();
    press("ArrowUp");
    expect(row("c")).toHaveFocus();
    press("Home");
    expect(row("a")).toHaveFocus();
    press("Escape");
    expect(more()).toHaveFocus();
    expect(more()).toHaveAttribute("aria-expanded", "false");
  });

  it("leaves the keys on the button when it was opened by pointer, which the arrows take into the list", () => {
    show({ more: [number("model")], moreVerbs: [verb("a"), verb("b")] });
    act(() => more().focus());
    fireEvent.click(more(), { detail: 1 });
    expect(more()).toHaveFocus();
    press("ArrowUp");
    expect(row("b")).toHaveFocus();
  });

  it("leaves a field its own arrows, and takes the first field where there is no row", () => {
    show({ more: [number("model")] });
    act(() => more().focus());
    fireEvent.click(more(), { detail: 0 });
    const field = screen.getByRole("spinbutton");
    expect(field).toHaveFocus();
    const event = new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});
