import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { connectionEvents } from "@/features/device/connectionEvents";
import { useUsbTargetAutoAdd, type UsbTargetAutoAddInput } from "../useUsbTargetAutoAdd";

function mount(initial: Partial<UsbTargetAutoAddInput> = {}) {
  const onSelectTargets = vi.fn<UsbTargetAutoAddInput["onSelectTargets"]>().mockResolvedValue(undefined);
  const input: UsbTargetAutoAddInput = { ready: true, selectedOutputTargets: ["hue"], onSelectTargets, ...initial };
  const view = renderHook((props: UsbTargetAutoAddInput) => useUsbTargetAutoAdd(props), { initialProps: input });
  return { view, input, onSelectTargets };
}

const userConnect = () => connectionEvents.emit({ portName: "COM3", connected: true, userInitiated: true });

describe("useUsbTargetAutoAdd", () => {
  it("saves usb as an output once the user connects a strip", () => {
    const { onSelectTargets } = mount();

    userConnect();

    expect(onSelectTargets).toHaveBeenCalledExactlyOnceWith(["usb", "hue"]);
  });

  // It used to switch USB back on, and save that, on every launch with the strip plugged in.
  it("leaves a strip that connected by itself as the user left it", () => {
    const { onSelectTargets } = mount();

    connectionEvents.emit({ portName: "COM3", connected: true });

    expect(onSelectTargets).not.toHaveBeenCalled();
  });

  it("does nothing when usb is already selected", () => {
    const { onSelectTargets } = mount({ selectedOutputTargets: ["usb"] });

    userConnect();

    expect(onSelectTargets).not.toHaveBeenCalled();
  });

  it("holds a connect made before the launch restore answered until it has", () => {
    const { view, input, onSelectTargets } = mount({ ready: false, selectedOutputTargets: [] });

    userConnect();
    expect(onSelectTargets).not.toHaveBeenCalled();
    view.rerender({ ...input, ready: true, selectedOutputTargets: ["hue"] });

    expect(onSelectTargets).toHaveBeenCalledExactlyOnceWith(["usb", "hue"]);
  });
});
