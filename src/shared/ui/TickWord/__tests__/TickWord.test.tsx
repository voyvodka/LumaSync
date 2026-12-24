import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { TickWord } from "../TickWord";

describe("TickWord", () => {
  it("opens in place and comes in anew only for another word", () => {
    const { rerender } = render(<TickWord id="ready">Ready</TickWord>);
    expect(screen.getByText("Ready")).not.toHaveAttribute("data-changed");

    rerender(<TickWord id="ready">Ready · 60 LED</TickWord>);
    expect(screen.getByText("Ready · 60 LED")).not.toHaveAttribute("data-changed");

    rerender(<TickWord id="streaming">Streaming</TickWord>);
    expect(screen.getByText("Streaming")).toHaveAttribute("data-changed", "true");
    expect(screen.queryByText("Ready · 60 LED")).toBeNull();
  });
});
