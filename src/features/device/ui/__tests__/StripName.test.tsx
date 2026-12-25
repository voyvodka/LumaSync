import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { shellStore } from "@/features/persistence/shellStore";
import type { ShellState } from "@/shared/contracts/shell";

import { StripName } from "../StripName";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const update = vi.hoisted(() => vi.fn<typeof shellStore.update>(async () => ({}) as ShellState));
vi.mock("@/features/persistence/shellStore", () => ({ shellStore: { update } }));

describe("StripName", () => {
  it("saves a name once when the field it closes on Enter blurs as it goes", async () => {
    render(<StripName stripId="usb-1" name="USB strip" renamed={false} headingId="heading" />);
    fireEvent.click(screen.getByTestId("strip-rename"));
    const input = screen.getByTestId("strip-name-input");
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "Desk" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.blur(input);
    });
    expect(update).toHaveBeenCalledTimes(1);
  });
});
