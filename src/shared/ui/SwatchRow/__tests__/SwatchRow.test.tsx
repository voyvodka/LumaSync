import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SwatchRow } from "../SwatchRow";

const SWATCHES = ["oak", "white", "black"].map((value) => ({ value, name: value, fill: value }));

function Harness({ from }: { from: string | null }) {
  const [value, setValue] = useState(from);
  return <SwatchRow label="Colour" value={value} swatches={SWATCHES} onChange={setValue} />;
}

const ring = () => screen.getByRole("radiogroup").querySelector<HTMLElement>("[aria-hidden]:not(button *)")!;
const at = () => Number(/translate\((\d+)px/.exec(ring().style.transform)?.[1]);

beforeEach(() => {
  vi.useFakeTimers();
  // 32 px each, side by side, as laid out.
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(32);
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
    return this.matches("[role=radio]") ? SWATCHES.findIndex(({ name }) => name === this.getAttribute("aria-label")) * 32 : 0;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("SwatchRow", () => {
  it("opens with its ring on what is chosen, and only then lets it travel", () => {
    render(<Harness from="white" />);
    expect(at()).toBe(48);
    expect(ring()).not.toHaveAttribute("data-placed");
    act(() => void vi.advanceTimersByTime(20));
    expect(ring()).toHaveAttribute("data-placed");
    fireEvent.click(screen.getByRole("radio", { name: "black" }));
    expect(at()).toBe(80);
    expect(ring()).toHaveAttribute("data-placed");
  });

  it("is on the last of a quick run of picks at once, none waited for", () => {
    render(<Harness from="oak" />);
    act(() => void vi.advanceTimersByTime(20));
    for (const name of ["white", "black", "white", "oak", "black"]) fireEvent.click(screen.getByRole("radio", { name }));
    expect(at()).toBe(80);
  });

  it("marks none for a colour that is not among them, and does not fly in from there", () => {
    render(<Harness from={null} />);
    expect(ring()).not.toBeVisible();
    act(() => void vi.advanceTimersByTime(20));
    fireEvent.click(screen.getByRole("radio", { name: "black" }));
    expect(ring()).toBeVisible();
    expect(ring()).not.toHaveAttribute("data-placed");
  });
});
