import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SceneChipData } from "../../state/useScenePlayer";
import { ScenesRow } from "../ScenesRow";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const chips: SceneChipData[] = ["a", "b", "c", "d"].map((id) => ({ id, name: id, swatch: "red", active: false }));

/** The list is 200 px wide with 500 px of chips: it scrolls. */
function overflowing() {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(500);
}

afterEach(() => vi.restoreAllMocks());

describe("ScenesRow", () => {
  it("fades only the edges that have more past them", () => {
    overflowing();
    render(<ScenesRow scenes={chips} onPick={() => {}} />);
    const list = screen.getByRole("radiogroup");
    expect(list).toHaveAttribute("data-more", "end");
    list.scrollLeft = 100;
    fireEvent.scroll(list);
    expect(list).toHaveAttribute("data-more", "both");
    list.scrollLeft = 300;
    fireEvent.scroll(list);
    expect(list).toHaveAttribute("data-more", "start");
  });

  // Six chips were six tab stops, and the arrows did nothing.
  it("is one tab stop, and the arrow keys move to the next scene and play it", () => {
    const onPick = vi.fn<(id: string) => void>();
    const scenes = chips.map((chip) => ({ ...chip, active: chip.id === "b" }));
    render(<ScenesRow scenes={scenes} onPick={onPick} />);
    const radios = screen.getAllByRole("radio");
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1, -1]);
    fireEvent.keyDown(radios[1]!, { key: "ArrowRight" });
    expect(onPick).toHaveBeenCalledWith("c");
    expect(radios[2]).toHaveFocus();
  });

  it("marks the scene that was pressed, not the one already playing when the page opens", async () => {
    const at = (active: string) => chips.map((chip) => ({ ...chip, active: chip.id === active }));
    const { rerender } = render(<ScenesRow scenes={at("b")} onPick={() => {}} />);
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    expect(screen.getByTestId("scene-b")).not.toHaveAttribute("data-picked");

    fireEvent.click(screen.getByTestId("scene-c"));
    rerender(<ScenesRow scenes={at("c")} onPick={() => {}} />);
    expect(screen.getByTestId("scene-c")).toHaveAttribute("data-picked");
    expect(screen.getByTestId("scene-b")).not.toHaveAttribute("data-picked");
  });

  it("fades nothing when every chip fits", () => {
    render(<ScenesRow scenes={chips} onPick={() => {}} />);
    expect(screen.getByRole("radiogroup")).not.toHaveAttribute("data-more");
  });

  it("leaves a vertical wheel to the page, even over an overflowing list", () => {
    overflowing();
    render(<ScenesRow scenes={chips} onPick={() => {}} />);
    const list = screen.getByRole("radiogroup");
    const wheel = new WheelEvent("wheel", { deltaY: 60, cancelable: true });
    list.dispatchEvent(wheel);
    expect(list.scrollLeft).toBe(0);
    expect(wheel.defaultPrevented).toBe(false);
  });
});
