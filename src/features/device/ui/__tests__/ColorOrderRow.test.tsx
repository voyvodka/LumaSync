import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  LED_TEST_STATUS,
  type LedTestPatternResult,
  type StartLedTestPatternPayload,
} from "@/shared/contracts/preview";
import type { LedColorOrder } from "@/shared/contracts/device";

import { renderWithShellStores } from "@/test/shellProviders";
import { ColorOrderRow } from "../StripHardwareRows";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      let value = key;
      for (const [k, v] of Object.entries(opts ?? {})) value = value.replace(`{{${k}}}`, String(v));
      return opts && Object.keys(opts).length > 0 ? `${key}|${JSON.stringify(opts)}` : value;
    },
  }),
}));

const calls: string[] = [];
const mockSave = vi.fn(async (hardware: Record<string, unknown>) => {
  calls.push(`save:${String(hardware.colorOrder)}`);
});

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    // A write lands on the strip the row belongs to; the assertions read that strip's hardware.
    update: async (fn: (current: Record<string, unknown>) => Record<string, unknown> | null) => {
      const partial = fn({ ledStrips: [{ id: "strip-1", enabled: true, transport: null, hardware: {} }] }) ?? {};
      const strips = partial.ledStrips as { hardware: Record<string, unknown> }[] | undefined;
      await mockSave(strips?.[0]?.hardware ?? {});
      return partial;
    },
  },
}));

const STARTED: LedTestPatternResult = {
  active: true,
  previewOnly: false,
  runId: 1,
  status: { code: LED_TEST_STATUS.PATTERN_STARTED, message: "", details: null },
};
const STOPPED: LedTestPatternResult = {
  active: false,
  previewOnly: false,
  runId: null,
  status: { code: LED_TEST_STATUS.PATTERN_STOPPED, message: "", details: null },
};

const start = vi.fn(async (payload: StartLedTestPatternPayload) => {
  calls.push(`start:${payload.pattern.kind === "channelProbe" ? payload.pattern.slot : "?"}`);
  return STARTED;
});
const stop = vi.fn(async () => {
  calls.push("stop");
  return STOPPED;
});
const onColorOrderChange = vi.fn((next: LedColorOrder) => {
  calls.push(`apply:${next}`);
});

// Derived from a real key: the i18n gate reads every quoted "ns:path" as a key reference.
const K = "lights:led.colorOrder.identify.button".replace(/\.button$/, "");
const IDENTIFY = "device:strip.action.identify";

function renderControl({ order = "rgb" as LedColorOrder, canIdentify = true } = {}) {
  return render(
    <ColorOrderRow
      stripId="strip-1"
      order={order}
      canIdentify={canIdentify}
      onChange={onColorOrderChange}
      identifyDeps={{ start, stop }}
    />,
  );
}

async function pick(color: "red" | "green" | "blue" | "other") {
  const button = await screen.findByRole("button", { name: new RegExp(`${K}.answer.${color}$`) });
  await waitFor(() => expect(button).not.toBeDisabled());
  fireEvent.click(button);
}

async function beginIdentify() {
  fireEvent.click(await screen.findByRole("button", { name: IDENTIFY }));
}

beforeEach(() => {
  calls.length = 0;
  vi.clearAllMocks();
});

describe("ColorOrderRow identify flow", () => {
  it("saves the literal answers, stops the probe, then retunes — in that order", async () => {
    renderControl();
    await beginIdentify();
    await pick("green");
    await pick("red");
    await pick("blue");

    fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${K}.apply`) }));

    await waitFor(() => expect(onColorOrderChange).toHaveBeenCalledWith("grb"));
    expect(mockSave).toHaveBeenCalledWith({ colorOrder: "grb" });
    expect(calls).toEqual(["start:0", "start:1", "start:2", "save:grb", "stop", "apply:grb"]);
    expect(start.mock.calls.map(([p]) => p.targets)).toEqual([["usb"], ["usb"], ["usb"]]);
    expect(await screen.findByText(new RegExp(`^${K}.verify\\|`))).toBeInTheDocument();
  });

  it("never retunes while the probe may still be lit", async () => {
    let releaseStop: (value: LedTestPatternResult) => void = () => {};
    stop.mockImplementationOnce(
      () =>
        new Promise<LedTestPatternResult>((resolve) => {
          calls.push("stop");
          releaseStop = resolve;
        }),
    );
    renderControl();
    await beginIdentify();
    await pick("green");
    await pick("red");
    await pick("blue");
    fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${K}.apply`) }));

    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(onColorOrderChange).not.toHaveBeenCalled();

    await act(async () => releaseStop(STOPPED));
    await waitFor(() => expect(onColorOrderChange).toHaveBeenCalledWith("grb"));
  });

  it("passes each question on to the next, focus on the live one", async () => {
    renderControl();
    await beginIdentify();
    await pick("green");

    const live = await screen.findByTestId("strip-identify-probe");
    expect(live).toHaveTextContent('"current":2');
    const leaving = document.querySelector('[role="dialog"] [inert]');
    expect(leaving).toHaveTextContent('"current":1');
    await waitFor(() => expect(live).toContainElement(document.activeElement as HTMLElement));
  });

  it("keeps the last step while the popover settles out", async () => {
    renderControl();
    await beginIdentify();
    const popover = (await screen.findByTestId("strip-identify-probe")).closest<HTMLElement>('[role="dialog"]')!;
    fireEvent.keyDown(document, { key: "Escape" });

    expect(popover).toHaveAttribute("aria-hidden", "true");
    expect(popover).toHaveTextContent(`${K}.prompt`);
    fireEvent.animationEnd(popover);
    expect(screen.queryByTestId("strip-identify-probe")).toBeNull();
  });

  it("rejects a colour already given for an earlier slot", async () => {
    renderControl();
    await beginIdentify();
    await pick("red");
    await pick("red");

    expect(await screen.findByRole("alert")).toHaveTextContent(`${K}.duplicate`);
    expect(calls).toEqual(["start:0", "start:1"]);
    expect(screen.getByText(new RegExp(`${K}.step\\|.*"current":2`))).toBeInTheDocument();
  });

  it("cancel mid-flow stops the probe and saves nothing", async () => {
    renderControl();
    await beginIdentify();
    await pick("green");
    await screen.findByText(new RegExp(`${K}.step\\|.*"current":2`));

    // The button that opened it closes it again, which cancels.
    fireEvent.click(screen.getByRole("button", { name: IDENTIFY }));

    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(mockSave).not.toHaveBeenCalled();
    expect(onColorOrderChange).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: IDENTIFY })).not.toBeDisabled());
  });

  it("'something else' stops the probe and points at chip type and firmware", async () => {
    renderControl();
    await beginIdentify();
    await pick("other");

    expect(await screen.findByRole("alert")).toHaveTextContent(`${K}.otherHint`);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("sends no stop when the probe never started — a bare stop turns the lights off", async () => {
    start.mockResolvedValueOnce({
      active: false,
      previewOnly: false,
      runId: null,
      status: { code: LED_TEST_STATUS.PATTERN_NO_CALIBRATION, message: "", details: null },
    });
    renderControl();
    await beginIdentify();

    expect(await screen.findByRole("alert")).toHaveTextContent(`${K}.errors.noCalibration`);
    expect(stop).not.toHaveBeenCalled();
  });

  it("says that Rust ended the test while it asks", async () => {
    const { setLighting } = renderWithShellStores(
      <ColorOrderRow stripId="strip-1" order="rgb" canIdentify identifyDeps={{ start, stop }} />,
    );
    await beginIdentify();
    const red = await screen.findByRole("button", { name: new RegExp(`${K}.answer.red$`) });
    await waitFor(() => expect(red).not.toBeDisabled());

    setLighting({ endedTestRun: 1 });

    expect(await screen.findByRole("alert")).toHaveTextContent(`${K}.errors.ended`);
    expect(stop).not.toHaveBeenCalled();
  });

  it("undo in the verify step puts the previous order back", async () => {
    renderControl({ order: "bgr" });
    await screen.findByLabelText(/currentAria\|.*"order":"BGR"/);
    await beginIdentify();
    await pick("green");
    await pick("red");
    await pick("blue");
    fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${K}.apply`) }));

    fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${K}.undo`) }));

    await waitFor(() => expect(onColorOrderChange).toHaveBeenLastCalledWith("bgr"));
    expect(mockSave).toHaveBeenLastCalledWith({ colorOrder: "bgr" });
    // Undo runs with no probe lit, so it sends no second stop.
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe("ColorOrderRow surface", () => {
  it("shows the saved order as an uppercase code", () => {
    renderControl({ order: "grb" });
    expect(screen.getByTestId("strip-color-order-value")).toHaveTextContent("GRB");
  });

  // A passive state reads as text: Identify is not offered rather than greyed.
  it("offers no Identify without a connected strip to light", () => {
    renderControl({ canIdentify: false });
    expect(screen.queryByRole("button", { name: IDENTIFY })).toBeNull();
    expect(screen.getByTestId("strip-color-order-value")).toHaveTextContent("RGB");
  });

  it("a pick from the list gives the focus back to the value", async () => {
    renderControl();
    fireEvent.click(screen.getByTestId("strip-color-order-value"));
    fireEvent.click(await screen.findByRole("option", { name: "BGR" }));
    // The list hands the pick over once its tint has landed.
    await waitFor(() => expect(onColorOrderChange).toHaveBeenCalledWith("bgr"));
    expect(screen.getByTestId("strip-color-order-value")).toHaveFocus();
  });

  it("the list saves before it retunes", async () => {
    renderControl();
    fireEvent.click(screen.getByTestId("strip-color-order-value"));
    fireEvent.click(await screen.findByRole("option", { name: "BGR" }));
    await waitFor(() => expect(onColorOrderChange).toHaveBeenCalledWith("bgr"));
    expect(calls).toEqual(["save:bgr", "apply:bgr"]);
  });
});
