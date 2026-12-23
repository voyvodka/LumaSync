import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { HueBridgeRow } from "../HueBridgeRow";

describe("HueBridgeRow", () => {
  it("says why its primary action is off, on the button and under the row", () => {
    render(
      <HueBridgeRow
        stateKey="streamFailed"
        word="Stopped"
        tone="error"
        note={null}
        primary={{ id: "startAgain", label: "Start again", onClick: () => {}, disabled: true, reason: "The mode is off." }}
        secondary={[]}
        more={[]}
        moreLabel=""
      />,
    );

    const button = screen.getByRole("button", { name: "Start again" });
    expect(button).toHaveProperty("disabled", true);
    expect(document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent).toBe("The mode is off.");
  });
});
