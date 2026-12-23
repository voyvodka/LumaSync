import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DeviceStateRow } from "../DeviceStateRow";

const menu = { label: "More", testId: "more", items: [] };

describe("DeviceStateRow", () => {
  it("keeps one live region across states, so the new word is read out", () => {
    const row = (stateKey: string, word: string) => (
      <DeviceStateRow label="Device" testId="row" stateKey={stateKey} word={word} tone="live" stateTestId="state" menu={menu} />
    );
    const { rerender } = render(row("a", "Connected"));
    const region = screen.getByTestId("state");

    rerender(row("b", "Disconnected"));

    expect(screen.getByTestId("state")).toBe(region);
    expect(region.textContent).toBe("Disconnected");
  });

  it("shows why a primary action is off and describes the button with it", () => {
    render(
      <DeviceStateRow
        label="Device"
        testId="row"
        stateKey="off"
        word="Idle"
        tone="ready"
        stateTestId="state"
        menu={menu}
        reason={{ id: "why", text: "Turn a mode on first." }}
        actions={
          <button type="button" disabled aria-describedby="why">
            Start again
          </button>
        }
      />,
    );

    const button = screen.getByRole("button", { name: "Start again" });
    expect(button).toHaveProperty("disabled", true);
    expect(document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "Turn a mode on first.",
    );
  });
});
