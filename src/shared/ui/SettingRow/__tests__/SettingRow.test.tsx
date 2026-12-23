import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SettingRow } from "../SettingRow";

/** happy-dom has no layout: say how wide a value is and how much of it shows. */
function stubWidths(content: number, box: number) {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(content);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(box);
}

describe("SettingRow", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("says the whole of a cut value on hover", () => {
    stubWidths(300, 176);
    render(<SettingRow label="Controller" value={<span>CH340 USB Serial · COM5</span>} />);
    const value = screen.getByText("CH340 USB Serial · COM5").parentElement!;
    fireEvent.pointerEnter(value);
    expect(value).toHaveAttribute("title", "CH340 USB Serial · COM5");
  });

  it("repeats nothing for a value that fits, also once the window has room for it", () => {
    stubWidths(300, 176);
    render(<SettingRow label="Controller" value="COM5" />);
    const value = screen.getByText("COM5");
    fireEvent.pointerEnter(value);
    stubWidths(176, 176);
    fireEvent.pointerEnter(value);
    expect(value).not.toHaveAttribute("title");
  });
});
