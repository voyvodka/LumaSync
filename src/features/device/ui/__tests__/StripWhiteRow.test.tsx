import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { FIRMWARE_PROFILE, LED_CHIP_TYPE } from "@/shared/contracts/device";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { StripWhiteRow, type StripWhiteRowProps } from "../StripWhiteRow";

const rgbw = { chipType: LED_CHIP_TYPE.SK6812_RGBW, firmwareProfile: FIRMWARE_PROFILE.LUMASYNC_V1 };

function renderRow(hardware: StripWhiteRowProps["hardware"]) {
  const onChange = vi.fn<StripWhiteRowProps["onChange"]>();
  render(<StripWhiteRow hardware={hardware} onChange={onChange} />);
  return onChange;
}

describe("StripWhiteRow", () => {
  it("opens on neutral where nothing was chosen, and saves a choice", () => {
    const onChange = renderRow(rgbw);
    expect(screen.getByTestId("strip-white-neutral")).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByTestId("strip-white-neutral"));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("strip-white-warm"));
    expect(onChange).toHaveBeenCalledWith({ whiteTone: "warm" });
  });

  it("shows the stored tone", () => {
    renderRow({ ...rgbw, whiteTone: "cool" });
    expect(screen.getByTestId("strip-white-cool")).toHaveAttribute("aria-checked", "true");
  });

  it.each([
    ["a three-colour chip", { ...rgbw, chipType: LED_CHIP_TYPE.WS2812B_GRB }],
    ["Adalight, which sends no white", { ...rgbw, firmwareProfile: FIRMWARE_PROFILE.ADALIGHT }],
  ])("is not there for %s", (_, hardware) => {
    renderRow(hardware);
    expect(screen.queryByTestId("strip-white")).toBeNull();
  });
});
