import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { connectionEvents, wledConnectionEvents } from "@/features/device/connectionEvents";
import { useUsbTargetAutoAdd, type UsbTargetAutoAddInput } from "../useUsbTargetAutoAdd";

function mount(initial: Partial<UsbTargetAutoAddInput> = {}) {
  const onSelectTargets = vi.fn<UsbTargetAutoAddInput["onSelectTargets"]>().mockResolvedValue(undefined);
  const input: UsbTargetAutoAddInput = { ready: true, selectedOutputTargets: ["hue"], onSelectTargets, ...initial };
  const view = renderHook((props: UsbTargetAutoAddInput) => useUsbTargetAutoAdd(props), { initialProps: input });
  return { view, input, onSelectTargets };
}

describe.each([
  ["a strip", () => connectionEvents.emit({ portName: "COM3" })],
  ["a WLED device", () => wledConnectionEvents.emit({ ip: "192.168.1.42" })],
])("useUsbTargetAutoAdd, for %s", (_device, userConnect) => {
  it("saves usb as an output once the user connects it", () => {
    const { onSelectTargets } = mount();

    userConnect();

    expect(onSelectTargets).toHaveBeenCalledExactlyOnceWith(["usb", "hue"]);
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
