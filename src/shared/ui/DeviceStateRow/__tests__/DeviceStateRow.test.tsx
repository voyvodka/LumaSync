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

  // "Retry" went as it was pressed, and the next Tab began at the top of the window.
  it("keeps the keyboard's place when the button that was pressed goes with its state", () => {
    const more = { ...menu, items: [{ id: "a", label: "A", onSelect: () => {} }] };
    const row = (stateKey: string, action?: string) => (
      <DeviceStateRow
        label="Device"
        testId="row"
        stateKey={stateKey}
        word={stateKey}
        tone="ready"
        stateTestId="state"
        menu={more}
        actions={action === undefined ? null : <button type="button">{action}</button>}
        power={<button type="button">Power</button>}
      />
    );
    const { rerender } = render(row("failed", "Retry"));
    screen.getByRole("button", { name: "Retry" }).focus();
    rerender(row("connecting"));
    expect(screen.getAllByTestId("more").find((button) => button.closest("[inert]") === null)).toHaveFocus();
    rerender(row("ready", "Flash"));
    expect(screen.getByRole("button", { name: "Flash" })).toHaveFocus();

    // A state that changes by itself takes the keyboard from nobody.
    const elsewhere = document.body.appendChild(document.createElement("input"));
    elsewhere.focus();
    rerender(row("failed", "Retry"));
    expect(elsewhere).toHaveFocus();
    elsewhere.remove();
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
