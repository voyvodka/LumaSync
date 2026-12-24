import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PageSwap } from "../PageSwap";

describe("PageSwap", () => {
  afterEach(() => document.documentElement.removeAttribute("data-reduced-motion"));

  it("keeps the old content until its exit ends, then drops it", () => {
    const { rerender } = render(<PageSwap id="a" way="next">Top-left</PageSwap>);
    rerender(<PageSwap id="b" way="next">Top-right</PageSwap>);

    const leaving = screen.getByText("Top-left");
    expect(leaving).toHaveAttribute("aria-hidden", "true");
    // Out of the tab order too: a field in the leaving page is not reachable while it fades.
    expect(leaving).toHaveAttribute("inert");
    expect(screen.getByText("Top-right")).toBeInTheDocument();

    fireEvent.animationEnd(leaving);
    expect(screen.queryByText("Top-left")).toBeNull();
  });

  it("changes at once with motion reduced, leaving nothing behind", () => {
    document.documentElement.setAttribute("data-reduced-motion", "");
    const { container, rerender } = render(<PageSwap id="a" way="next">Top-left</PageSwap>);
    const box = container.firstElementChild!;
    const atRest = box.className;
    rerender(<PageSwap id="b" way="next">Top-right</PageSwap>);

    expect(screen.queryByText("Top-left")).toBeNull();
    expect(screen.getByText("Top-right")).toBeInTheDocument();
    // The soft edges are for two pages passing; kept, they faded the row's ends for good.
    expect(box.className).toBe(atRest);
  });

  it("does not page when only the content changes under the same id", () => {
    const { rerender } = render(<PageSwap id="a" way="next">One</PageSwap>);
    rerender(<PageSwap id="a" way="next">One, updated</PageSwap>);

    expect(screen.queryByText("One")).toBeNull();
    expect(screen.getByText("One, updated")).not.toHaveAttribute("aria-hidden");
  });
});
