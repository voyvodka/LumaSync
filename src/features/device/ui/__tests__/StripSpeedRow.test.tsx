import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { FIRMWARE_PROFILE, SERIAL_BAUD_RATES } from "@/shared/contracts/device";
import type { StripHardware } from "@/shared/contracts/strips";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => [key, ...Object.values(values ?? {})].join(" "),
    i18n: { language: "en" },
  }),
}));

import { StripSpeedRow, type StripSpeedRowProps } from "../StripSpeedRow";

const ADALIGHT: StripHardware = { firmwareProfile: FIRMWARE_PROFILE.ADALIGHT };

function row(props: Partial<StripSpeedRowProps> = {}) {
  const onChange = vi.fn<StripSpeedRowProps["onChange"]>();
  const onCheck = vi.fn<StripSpeedRowProps["onCheck"]>();
  const element = (more: Partial<StripSpeedRowProps> = {}) => (
    <StripSpeedRow
      hardware={ADALIGHT}
      connected
      inUse={false}
      checking={false}
      onChange={onChange}
      onCheck={onCheck}
      {...props}
      {...more}
    />
  );
  const { rerender } = render(element());
  return { onChange, onCheck, update: (more: Partial<StripSpeedRowProps>) => rerender(element(more)) };
}

describe("StripSpeedRow", () => {
  it.each([
    ["LumaSync v1", { firmwareProfile: FIRMWARE_PROFILE.LUMASYNC_V1, serialBaud: 500_000 }],
    ["a firmware nobody picked", {}],
  ] as const)("has no row for %s, whose speed is fixed", (_, hardware) => {
    row({ hardware });
    expect(screen.queryByTestId("strip-speed-value")).toBeNull();
  });

  it("shows the usual speed until one is saved, and offers every speed there is", () => {
    const { update } = row();
    const value = screen.getByTestId("strip-speed-value");
    expect(value).toHaveTextContent("115,200");
    expect(value).toHaveAccessibleName("device:strip.speed.current 115,200");
    fireEvent.click(value);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(
      SERIAL_BAUD_RATES.map((baud) => baud.toLocaleString("en")),
    );
    update({ hardware: { ...ADALIGHT, serialBaud: 1_000_000 } });
    expect(value).toHaveTextContent("1,000,000");
  });

  it("hands over the speed that was picked, and nothing for the one in use", async () => {
    const { onChange } = row({ hardware: { ...ADALIGHT, serialBaud: 230_400 } });
    const pick = async (speed: string) => {
      fireEvent.click(screen.getByTestId("strip-speed-value"));
      fireEvent.click(within(screen.getByRole("listbox")).getByRole("option", { name: speed }));
      await waitFor(() => expect(screen.getByTestId("strip-speed-value")).toHaveAttribute("aria-expanded", "false"));
    };
    await pick("230,400");
    expect(onChange).not.toHaveBeenCalled();
    await pick("500,000");
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ serialBaud: 500_000 });
  });

  it("listens at the speed that is shown, one check at a time and only with the strip connected", () => {
    const { onCheck, update } = row({ hardware: { ...ADALIGHT, serialBaud: 500_000 } });
    fireEvent.click(screen.getByTestId("strip-speed-check"));
    expect(onCheck).toHaveBeenCalledExactlyOnceWith(500_000);
    update({ checking: true });
    expect(screen.getByTestId("strip-speed-check")).toBeDisabled();
    update({ connected: false });
    expect(screen.queryByTestId("strip-speed-check")).toBeNull();
  });

  it("keeps its speed while a check listens at it, so the answer is about the speed that is shown", () => {
    const { onChange, update } = row();
    update({ checking: true });
    const value = screen.getByTestId("strip-speed-value");
    fireEvent.click(value);
    expect(value).toBeDisabled();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    update({ checking: false });
    fireEvent.click(value);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });

  it("never opens the port of a strip the lights are using, and says how to tell instead", async () => {
    const { onCheck, update } = row({ inUse: true });
    expect(screen.queryByTestId("strip-speed-in-use")).toBeNull();
    fireEvent.click(screen.getByTestId("strip-speed-check"));
    expect(onCheck).not.toHaveBeenCalled();
    expect(screen.getByTestId("strip-speed-in-use")).toHaveTextContent("device:strip.speed.inUse");
    update({ inUse: false });
    await waitFor(() => expect(screen.queryByTestId("strip-speed-in-use")).toBeNull());
    // Lit again later: nobody has asked since.
    update({ inUse: true });
    expect(screen.queryByTestId("strip-speed-in-use")).toBeNull();
  });
});
