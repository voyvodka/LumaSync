import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { type LightingControlActions, LightingControlProvider, type LightingControlState } from "@/features/mode/state/lightingControl";

import type { ListedLight } from "../../../model/lightList";
import type { HueIdentify } from "../../../state/useHueIdentify";
import type { StripBlink } from "../../../state/useStripBlink";
import { lightNow } from "../../dock/__tests__/renderCard";
import { useLightControls } from "../useLightControls";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const one = (over: Partial<ListedLight>): ListedLight => ({
  id: "usb-s1",
  light: { id: "usb-s1", kind: "usb", name: "Desk", zone: null, family: null, lightCount: null, lightIds: ["l-a"], ghost: false, unread: false, unmatched: false, stripId: "s1", zones: 1, paintKey: null },
  paintKey: "desk",
  lightId: "desk",
  group: "strips",
  look: "lightstrip",
  now: { ...lightNow("connected", "COM3"), id: "desk" },
  word: null,
  ...over,
});
const LAMP = one({ id: "hue-0", lightId: "hue", group: "hue" });

function setUp({ failure = null }: { failure?: StripBlink["failure"] } = {}) {
  const identify: HueIdentify = { busyId: null, failure: null, identify: vi.fn<HueIdentify["identify"]>() };
  const blink: StripBlink = { busyId: null, failure, blink: vi.fn<StripBlink["blink"]>(async () => {}) };
  const switchLight = vi.fn<LightingControlActions["switchLight"]>(async () => {});
  const state: LightingControlState = { lightingMode: { kind: "off" }, isModeTransitioning: false, hueHeldOutReason: null, forApp: false, endedTestRun: 0, calibration: undefined, localSink: null, bootstrapDone: true };
  const actions: LightingControlActions = { changeMode: () => {}, switchLight, stopHue: async () => {} };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <LightingControlProvider state={state} actions={actions}>
      {children}
    </LightingControlProvider>
  );
  const setOnScreen = vi.fn<(channelId: number) => void>();
  const { result } = renderHook(() => useLightControls({ identify, blink, canIdentify: true, setOnScreen, channels: [{ channelIndex: 0, channelId: 7, x: 0, y: 0, z: 0 }] }), { wrapper });
  return { of: result.current, identify, blink, switchLight, setOnScreen };
}

describe("useLightControls", () => {
  it("sets a lamp on the real screen by the bridge's number for it, and not one that is out of reach", () => {
    const { of, setOnScreen } = setUp();
    of(LAMP).onScreen!.onPress();
    expect(setOnScreen).toHaveBeenCalledWith(7);
    expect(of(one({})).onScreen).toBeNull();
    expect(of({ ...LAMP, light: { ...LAMP.light, ghost: true } }).onScreen).toBeNull();
    expect(of({ ...LAMP, now: { ...lightNow("disconnected", ""), id: "hue" } }).onScreen!.blocked).toBe(true);
  });

  it("switches a strip by its own light, and a Hue lamp with all of Hue, which it says", () => {
    const { of, switchLight } = setUp();
    of(one({})).turn!.onChange(false);
    expect(switchLight).toHaveBeenLastCalledWith({ id: "desk" }, false);
    const lamp = of(LAMP).turn!;
    lamp.onChange(true);
    expect(switchLight).toHaveBeenLastCalledWith({ id: "hue" }, true);
    expect([of(one({})).turn!.hint, lamp.hint]).toEqual([null, "roomMap:view.list.hueTogether"]);
  });

  it("offers no switch for one in trouble, and none for a drawing of no light", () => {
    const { of } = setUp();
    expect(of(one({ now: lightNow("disconnected", "COM3") })).turn).toBeNull();
    expect(of(one({ lightId: null })).turn).toBeNull();
  });

  it("blinks a lamp's own lights through the bridge, and a strip as the light it is", () => {
    const { of, identify, blink } = setUp();
    of(LAMP).blink.onPress();
    expect(identify.identify).toHaveBeenCalledWith("usb-s1", ["l-a"]);
    of(one({})).blink.onPress();
    expect(blink.blink).toHaveBeenCalledWith("usb-s1", "desk");
  });

  it("holds the blink of a strip that is off or not there, and says why one did not reach it", () => {
    const { of } = setUp({ failure: { id: "usb-s1", outcome: "notSent" } });
    expect(of(one({ now: { ...lightNow("disconnected", "COM3"), off: true } })).blink.blocked).toBe("roomMap:view.blinkOff");
    expect(of(one({ now: lightNow("disconnected", "COM3") })).blink.blocked).toBe("roomMap:view.blinkOffline");
    expect(of(one({})).blink.failure).toBe("device:strip.flash.notSent");
    expect(of(one({ id: "usb-s2" })).blink.failure).toBeNull();
  });
});
