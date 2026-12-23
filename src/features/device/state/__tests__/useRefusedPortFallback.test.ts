import { act, renderHook } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEVICE_ERROR_CODES } from "@/shared/contracts/device";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";

import { connectionEvents } from "../../connectionEvents";
import { useRefusedPortFallback, type RefusedPortFallbackInput } from "../useRefusedPortFallback";

function harness() {
  const onFallbackTargets = vi.fn<RefusedPortFallbackInput["onSelectTargets"]>().mockResolvedValue(undefined);
  const selectedOutputTargetsRef = createRef<HueRuntimeTarget[]>() as { current: HueRuntimeTarget[] };
  selectedOutputTargetsRef.current = ["usb"];
  const hueStartConfigRef = { current: null as unknown };
  const input: RefusedPortFallbackInput = {
    selectedOutputTargetsRef,
    hueStartConfigRef,
    onSelectTargets: onFallbackTargets,
  };
  const view = renderHook((props: RefusedPortFallbackInput) => useRefusedPortFallback(props), { initialProps: input });
  return { view, input, onFallbackTargets, hueStartConfigRef, selectedOutputTargetsRef };
}

const unsupported = {
  portName: "/dev/cu.Bluetooth-Incoming-Port",
  connected: false,
  unsupportedReason: DEVICE_ERROR_CODES.PORT_UNSUPPORTED,
} as const;

describe("useRefusedPortFallback", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("boot-time unsupported-port fallback (INV-33)", () => {
    it("uses the raw filter so the dropped target is never re-added by the normalizer", () => {
      const { onFallbackTargets, selectedOutputTargetsRef } = harness();
      selectedOutputTargetsRef.current = ["usb"];

      act(() => {
        connectionEvents.emit(unsupported);
      });

      // normalizeOutputTargets([]) would have returned ["usb"] here.
      expect(onFallbackTargets).toHaveBeenCalledWith([]);
    });

    // No bridge is paired, so nothing took over: "switched to Hue-only" would be false.
    it("reports no fallback when Hue did not take over", () => {
      const { view, selectedOutputTargetsRef } = harness();
      selectedOutputTargetsRef.current = ["usb"];

      act(() => {
        connectionEvents.emit(unsupported);
      });
      expect(view.result.current.usbUnsupportedNotice).toBe(true);
      expect(view.result.current.usbUnsupportedHueFallback).toBe(false);
    });

    it("reports the Hue fallback when Hue is what is left", () => {
      const { view, selectedOutputTargetsRef } = harness();
      selectedOutputTargetsRef.current = ["usb", "hue"];

      act(() => {
        connectionEvents.emit(unsupported);
      });
      expect(view.result.current.usbUnsupportedHueFallback).toBe(true);
    });

    it("auto-adds hue when a bridge is paired so the user keeps an output sink", () => {
      const { view, onFallbackTargets, selectedOutputTargetsRef, hueStartConfigRef } = harness();
      selectedOutputTargetsRef.current = ["usb"];
      hueStartConfigRef.current = { bridgeIp: "192.168.1.10" };

      act(() => {
        connectionEvents.emit(unsupported);
      });
      expect(onFallbackTargets).toHaveBeenCalledWith(["hue"]);
      expect(view.result.current.usbUnsupportedHueFallback).toBe(true);
    });

    it("recovers a previously emptied target set when a bridge is paired", () => {
      const { onFallbackTargets, selectedOutputTargetsRef, hueStartConfigRef } = harness();
      selectedOutputTargetsRef.current = [];
      hueStartConfigRef.current = { bridgeIp: "192.168.1.10" };

      act(() => {
        connectionEvents.emit(unsupported);
      });
      expect(onFallbackTargets).toHaveBeenCalledWith(["hue"]);
    });

    it("does nothing when there is neither usb to drop nor hue to add", () => {
      const { onFallbackTargets, selectedOutputTargetsRef } = harness();
      selectedOutputTargetsRef.current = [];

      act(() => {
        connectionEvents.emit(unsupported);
      });
      expect(onFallbackTargets).not.toHaveBeenCalled();
    });

    it("ignores connected events and rejections without an unsupported reason", () => {
      const { onFallbackTargets } = harness();

      act(() => {
        connectionEvents.emit({ portName: "/dev/ttyUSB0", connected: true });
        connectionEvents.emit({ portName: "/dev/ttyUSB0", connected: false });
      });
      expect(onFallbackTargets).not.toHaveBeenCalled();
    });

    // The timer belongs to the notice, so a second rejection gets its own full look.
    it("gives a second rejection the full notice time", () => {
      vi.useFakeTimers();
      const { view, selectedOutputTargetsRef } = harness();
      selectedOutputTargetsRef.current = ["usb"];

      act(() => {
        connectionEvents.emit(unsupported);
      });
      act(() => {
        vi.advanceTimersByTime(4_000);
      });
      act(() => {
        connectionEvents.emit(unsupported);
      });
      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      expect(view.result.current.usbUnsupportedNotice).toBe(true);

      act(() => {
        vi.advanceTimersByTime(4_000);
      });
      expect(view.result.current.usbUnsupportedNotice).toBe(false);
    });

    // A handler that changed identity re-subscribed, clearing the timer and stranding the notice.
    it("still dismisses the notice after the select handler changes", () => {
      vi.useFakeTimers();
      const { view, input, selectedOutputTargetsRef } = harness();
      selectedOutputTargetsRef.current = ["usb"];

      act(() => {
        connectionEvents.emit(unsupported);
      });
      view.rerender({ ...input, onSelectTargets: vi.fn<RefusedPortFallbackInput["onSelectTargets"]>().mockResolvedValue(undefined) });
      act(() => {
        vi.advanceTimersByTime(6_000);
      });
      expect(view.result.current.usbUnsupportedNotice).toBe(false);
    });

    it("unsubscribes on unmount", () => {
      const { view, onFallbackTargets, selectedOutputTargetsRef } = harness();
      selectedOutputTargetsRef.current = ["usb"];
      view.unmount();

      act(() => {
        connectionEvents.emit(unsupported);
      });
      expect(onFallbackTargets).not.toHaveBeenCalled();
    });
  });
});
