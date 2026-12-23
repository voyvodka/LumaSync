// Start again and Reconnect run the lighting transaction: Hue joins the running
// mode, so with none running there is nothing for them to do.

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { HuePageProps } from "../HuePage";
import { HuePage } from "../HuePage";
import { hueState, renderPage, runtime, shownByTestId } from "./hueFixture";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// Stubbed so nothing here can reach the Tauri transport.
vi.mock("@/features/mode/modeApi", () => ({}));
vi.mock("@/features/hue/ui/HueChannels", () => ({ HueChannels: () => null }));

type Restart = HuePageProps["onRestartHue"];

const failed = hueState({ runtimeStatus: runtime("Failed", "TRANSIENT_RETRY_EXHAUSTED") });
const cleared = hueState({ runtimeStatus: runtime("Idle", "CONFIG_NOT_READY_GATE_BLOCKED") });
const stopped = hueState({ runtimeStatus: runtime("Idle", "HUE_STREAM_STOPPED") });
const startAgain = () => screen.getByRole("button", { name: "hue:page.startAgain" });

const page = (hue: HuePageProps["hue"], props: Partial<HuePageProps>) => (
  <HuePage
    isActive
    hue={hue}
    channelPlacements={[]}
    onPositionChange={async () => {}}
    persistError={false}
    zones={[]}
    onStopHue={async () => {}}
    onRestartHue={async () => "OUTPUTS_APPLIED"}
    lightingOff={false}
    leftOutReason={null}
    {...props}
  />
);

describe("HuePage — restarting Hue", () => {
  it.each([
    ["a stream that stopped", failed],
    ["a start the bridge has answered since", cleared],
  ])("while lighting is off, disables the button on %s and says why", (_name, hue) => {
    const onRestartHue = vi.fn<Restart>(async () => "OUTPUTS_APPLIED");
    renderPage(hue, { lightingOff: true, onRestartHue });

    const button = startAgain();
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription("hue:page.lightingOff");
    fireEvent.click(button);
    expect(onRestartHue).not.toHaveBeenCalled();
  });

  it("does not say it can start now while lighting is off", () => {
    renderPage(cleared, { lightingOff: true });

    expect(screen.getByTestId("hue-gate-cleared")).toHaveTextContent("hue:runtime.checklist.didNotStart");
    expect(screen.queryByText(/canStartNow/)).toBeNull();
  });

  // The refusal ends in a stop that puts the lights back, so the runtime reads
  // "stopped" and the row used to go to a plain Ready with nothing to press.
  it("still offers it, with the reason, after a refusal the strip outlived", async () => {
    let answer: (code: "OUTPUTS_APPLIED_PARTIAL") => void = () => {};
    const onRestartHue = vi.fn<Restart>(() => new Promise((resolve) => (answer = resolve)));
    const view = renderPage(failed, { onRestartHue });
    fireEvent.click(startAgain());

    view.rerender(page(stopped, { onRestartHue, leftOutReason: "inUse" }));
    expect(startAgain(), "the pressed button stays while it runs").toHaveAttribute("aria-busy", "true");
    await act(async () => answer("OUTPUTS_APPLIED_PARTIAL"));

    expect(screen.getByTestId("hue-left-out")).toHaveTextContent("hue:runtime.leftOut.inUse");
    await waitFor(() => expect(startAgain()).toBeEnabled());
    fireEvent.click(startAgain());
    expect(onRestartHue).toHaveBeenCalledTimes(2);
  });

  it("shows an error, with its code, when the request itself fails", async () => {
    renderPage(failed, { onRestartHue: vi.fn<Restart>(async () => null) });

    fireEvent.click(startAgain());

    const note = await screen.findByTestId("hue-restart-failed");
    expect(note).toHaveTextContent("hue:page.restartFailed");
    fireEvent.click(note.querySelector("button")!);
    expect(await screen.findByText("HUE_STREAM_RECOVERY_FAILED")).toBeInTheDocument();
  });

  it("says lighting went off when the mode ended just before the press", async () => {
    const onRestartHue = vi.fn<Restart>(async () => "OUTPUTS_NOTHING_RUNNING");
    const view = renderPage(failed, { onRestartHue });

    fireEvent.click(startAgain());
    expect(await screen.findByTestId("hue-restart-failed")).toHaveTextContent("hue:page.lightingOff");

    // The snapshot catches up: the button's own reason says it now, once.
    view.rerender(page(failed, { onRestartHue, lightingOff: true }));
    expect(shownByTestId("hue-restart-failed")).toBeNull();
    expect(startAgain()).toHaveAccessibleDescription("hue:page.lightingOff");
  });
});
