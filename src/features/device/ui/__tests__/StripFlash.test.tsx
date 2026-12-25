import { render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as stripFlash from "../../state/stripFlash";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
const flashStrip = vi.hoisted(() => vi.fn<typeof stripFlash.flashStrip>(async () => "lit"));
vi.mock("../../state/stripFlash", () => ({ flashStrip, markStripLit: () => {} }));

import { StripFlash } from "../StripFlash";

beforeEach(() => void flashStrip.mockClear());

describe("StripFlash — the flash after adding", () => {
  // StrictMode runs an effect twice; two flashes would light the strip twice on hardware.
  it("flashes once, even under StrictMode, and asks", async () => {
    const onAutoDone = vi.fn<() => void>();
    render(
      <StrictMode>
        <StripFlash stripId="s" label="flash" onProblem={() => {}} auto onAutoDone={onAutoDone} />
      </StrictMode>,
    );
    expect(await screen.findByTestId("strip-flash-question")).toBeInTheDocument();
    expect(flashStrip).toHaveBeenCalledExactlyOnceWith("s");
  });

  it("waits while the button cannot be pressed", () => {
    render(<StripFlash stripId="s" label="flash" onProblem={() => {}} auto disabled />);
    expect(flashStrip).not.toHaveBeenCalled();
  });
});
