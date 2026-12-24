import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  FIRMWARE_PIXEL_LAYOUT,
  FIRMWARE_PROFILE,
  LED_CHIP_TYPE,
  type FirmwareProfile,
  type LedChipType,
} from "@/shared/contracts/device";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/features/persistence/shellStore", () => ({ shellStore: { update: async () => ({}) } }));

import { ChipRow, FirmwareRow } from "../StripHardwareRows";

const V1 = FIRMWARE_PROFILE.LUMASYNC_V1;
const ADALIGHT = FIRMWARE_PROFILE.ADALIGHT;

describe("FirmwareRow", () => {
  it("a pick with nothing reported is saved at once", () => {
    const onChange = vi.fn<(next: FirmwareProfile) => void>();
    render(<FirmwareRow profile={V1} advertised={undefined} dontAsk={false} onChange={onChange} />);
    fireEvent.click(screen.getByTestId(`strip-firmware-${ADALIGHT}`));
    expect(onChange).toHaveBeenCalledWith(ADALIGHT);
  });

  it("picking against what the controller reports asks first, beside the choice", () => {
    const onChange = vi.fn<(next: FirmwareProfile) => void>();
    render(<FirmwareRow profile={V1} advertised={V1} dontAsk={false} onChange={onChange} />);

    fireEvent.click(screen.getByTestId(`strip-firmware-${ADALIGHT}`));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("strip-firmware-confirm-yes"));
    expect(onChange).toHaveBeenCalledWith(ADALIGHT);
  });

  it("keeps the question's words while it settles out, then lets it go", () => {
    render(<FirmwareRow profile={V1} advertised={V1} dontAsk={false} onChange={() => {}} />);
    fireEvent.click(screen.getByTestId(`strip-firmware-${ADALIGHT}`));
    const question = screen.getByTestId("strip-firmware-confirm");
    const words = question.textContent;
    fireEvent.click(screen.getByText("device:strip.firmware.cancel"));

    const popover = question.closest<HTMLElement>('[role="dialog"]')!;
    expect(popover).toHaveAttribute("aria-hidden", "true");
    expect(question).toHaveTextContent(words!);
    fireEvent.animationEnd(popover);
    expect(screen.queryByTestId("strip-firmware-confirm")).toBeNull();
  });

  // The question floats beside the whole group, which takes no focus itself: it fell to the page.
  it.each([
    ["No", "{Enter}", V1],
    ["Escape", "{Escape}", V1],
    ["Yes", "{Tab}{Enter}", ADALIGHT],
  ] as const)("hands the keyboard back to the chosen firmware after %s", async (_, keys, chosen) => {
    const Row = () => {
      const [profile, setProfile] = useState<FirmwareProfile>(V1);
      return <FirmwareRow profile={profile} advertised={V1} dontAsk={false} onChange={setProfile} />;
    };
    const user = userEvent.setup();
    render(<Row />);
    act(() => screen.getByTestId(`strip-firmware-${V1}`).focus());
    await user.keyboard("{ArrowRight}");
    expect(screen.getByText("device:strip.firmware.cancel")).toHaveFocus();

    await user.keyboard(keys);
    const radio = screen.getByTestId(`strip-firmware-${chosen}`);
    expect(radio).toHaveAttribute("aria-checked", "true");
    expect(radio).toHaveFocus();
  });

  it("the saved don't-ask choice is honoured", () => {
    const onChange = vi.fn<(next: FirmwareProfile) => void>();
    render(<FirmwareRow profile={V1} advertised={V1} dontAsk onChange={onChange} />);
    fireEvent.click(screen.getByTestId(`strip-firmware-${ADALIGHT}`));
    expect(onChange).toHaveBeenCalledWith(ADALIGHT);
    expect(screen.queryByTestId("strip-firmware-confirm")).toBeNull();
  });

  it("says so only when the chosen profile disagrees with the controller", () => {
    const { rerender } = render(<FirmwareRow profile={V1} advertised={V1} dontAsk={false} onChange={() => {}} />);
    expect(screen.queryByTestId("strip-firmware-note")).toBeNull();
    rerender(<FirmwareRow profile={ADALIGHT} advertised={V1} dontAsk={false} onChange={() => {}} />);
    expect(screen.getByTestId("strip-firmware-note")).toHaveTextContent("device:strip.firmware.mismatch");
  });
});

describe("ChipRow", () => {
  const renderChip = (chip: LedChipType, profile: FirmwareProfile, layout?: (typeof FIRMWARE_PIXEL_LAYOUT)[keyof typeof FIRMWARE_PIXEL_LAYOUT]) =>
    render(<ChipRow chip={chip} profile={profile} advertisedLayout={layout} onChange={() => {}} />);

  it("warns about RGBW only under Adalight", () => {
    renderChip(LED_CHIP_TYPE.SK6812_RGBW, ADALIGHT);
    expect(screen.getByText("lights:led.chipType.sk6812AdalightWarning")).toBeInTheDocument();
  });

  it("marks a chip the firmware's pixel layout disagrees with", () => {
    renderChip(LED_CHIP_TYPE.WS2812B_GRB, V1, FIRMWARE_PIXEL_LAYOUT.RGBW);
    expect(screen.getByText("lights:led.chipType.firmwareExpectsRgbw")).toBeInTheDocument();
  });

  it("says nothing when they agree or the firmware is unknown", () => {
    renderChip(LED_CHIP_TYPE.WS2812B_GRB, V1, FIRMWARE_PIXEL_LAYOUT.RGB);
    expect(screen.queryByText(/lights:led.chipType/)).toBeNull();
  });
});
