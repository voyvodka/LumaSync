import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type * as lightsApi from "@/features/lights/lightsApi";
import type { UpdateLightStatusCode } from "@/shared/contracts/lights";
import { lightsNow, stripRow } from "@/test/lights";

import { StripName } from "../StripName";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const updateLight = vi.hoisted(() => vi.fn<typeof lightsApi.updateLight>());
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}), updateLight }));
const answers = (code: UpdateLightStatusCode) =>
  updateLight.mockResolvedValueOnce({ status: { code, message: "", details: null }, snapshot: lightsNow(stripRow()) });

async function rename(to: string) {
  fireEvent.click(screen.getByTestId("strip-rename"));
  const input = screen.getByTestId("strip-name-input");
  fireEvent.change(input, { target: { value: to } });
  await act(async () => void fireEvent.keyDown(input, { key: "Enter" }));
}

describe("StripName", () => {
  it("saves a name once when the field it closes on Enter blurs as it goes", async () => {
    answers("LIGHT_UPDATED");
    render(<StripName stripId="usb-1" name="USB strip" renamed={false} headingId="heading" />);
    fireEvent.click(screen.getByTestId("strip-rename"));
    const input = screen.getByTestId("strip-name-input");
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "Desk" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.blur(input);
    });
    expect(updateLight).toHaveBeenCalledExactlyOnceWith("usb-1", { name: "Desk" });
  });

  it("keeps whole characters of a name that is too long", async () => {
    answers("LIGHT_UPDATED");
    render(<StripName stripId="usb-1" name="USB strip" renamed={false} headingId="heading" />);
    await rename(`a${"😀".repeat(60)}`);
    expect(updateLight).toHaveBeenLastCalledWith("usb-1", { name: `a${"😀".repeat(39)}` });
  });

  it("says a name that was not saved, until the next try", async () => {
    answers("LIGHT_NOT_SAVED");
    render(<StripName stripId="usb-1" name="USB strip" renamed={false} headingId="heading" />);
    await rename("Desk");
    expect(screen.getByTestId("strip-name-failed")).toBeInTheDocument();
    answers("LIGHT_UPDATED");
    await rename("Shelf");
    await waitFor(() => expect(screen.queryByTestId("strip-name-failed")).toBeNull());
  });
});
