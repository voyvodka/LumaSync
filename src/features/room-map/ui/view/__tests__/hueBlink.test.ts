import { act, renderHook } from "@testing-library/react";
import type { TFunction } from "i18next";
import { describe, expect, it, vi } from "vitest";

import { HUE_IDENTIFY_SIGNAL_MS, HUE_IDENTIFY_STATUS, HUE_RUNTIME_STATUS, type HueIdentifyStatus } from "@/shared/contracts/hue";

import { type HueIdentify, useHueIdentify } from "../../../state/useHueIdentify";
import { blinkStatus, hueBlink } from "../hueBlink";

const identifyHueLights = vi.hoisted(() => vi.fn<() => Promise<HueIdentifyStatus>>());
vi.mock("@/features/hue/hueOnboardingApi", () => ({ identifyHueLights }));

const t = ((key: string) => key) as unknown as TFunction;
const idle: HueIdentify = { busyId: null, failure: null, identify: vi.fn<HueIdentify["identify"]>() };
const light = { id: "hue-0", lightIds: ["l-a"], ghost: false, unread: false };

describe("hueBlink", () => {
  it("blinks the light's own bulbs when nothing is in the way", () => {
    const blink = hueBlink(idle, light, true, t);
    expect(blink.blocked).toBeNull();
    blink.onPress();
    expect(idle.identify).toHaveBeenCalledWith("hue-0", ["l-a"]);
  });

  it("gives the reason nearest the light first", () => {
    const blocked = (target: typeof light, canIdentify = false) => hueBlink(idle, target, canIdentify, t).blocked;
    expect(blocked({ ...light, ghost: true })).toBe("roomMap:inspector.hueGhostShort");
    expect(blocked({ ...light, lightIds: [] })).toBe("roomMap:view.identifyUnmatched");
    expect(blocked(light)).toBe("roomMap:view.identifyUnavailable");
    expect(blocked(light, true)).toBeNull();
  });

  it("does not call a light unmatched while the bridge's list has not been read", () => {
    const unread = { ...light, lightIds: [], unread: true };
    expect(hueBlink(idle, unread, true, t).blocked).toBe("roomMap:view.identifyUnread");
    expect(hueBlink(idle, unread, false, t).blocked).toBe("roomMap:view.identifyUnavailable");
  });

  // The bridge answers; trying again fails the same way until it is paired again.
  it("sends a refused key to pairing, not to the network", () => {
    const failure = { id: "hue-0", code: HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED };
    expect(hueBlink({ ...idle, failure }, light, true, t).failure).toBe("roomMap:view.identifyRepair");
  });

  // A stream still starting, or one that does not carry the light: only the press can tell.
  it("says a stream could not reach the light, and lets it be tried again", () => {
    const failure = { id: "hue-0", code: HUE_IDENTIFY_STATUS.BLOCKED_STREAMING };
    expect(hueBlink({ ...idle, failure }, light, true, t)).toMatchObject({ blocked: null, failure: "hue:channelMap.identifyBlocked" });
  });

  // Pressed, it did nothing and said nothing: one light blinks at a time, or neither tells which it is.
  it("holds the button while another light blinks, says so, and is there again after it", async () => {
    vi.useFakeTimers();
    identifyHueLights.mockResolvedValue({ code: HUE_IDENTIFY_STATUS.OK, message: "", details: null });
    const other = { id: "hue-1", lightIds: ["l-b"], ghost: false, unread: false };
    const { result } = renderHook(() => useHueIdentify("192.0.2.1"));
    const blink = (target: typeof light) => hueBlink(result.current, target, true, t);
    await act(async () => blink(light).onPress());
    expect(blink(light)).toMatchObject({ busy: true, blocked: null });
    expect(blink(other)).toMatchObject({ busy: false, blocked: "roomMap:view.identifyOther" });
    await act(async () => vi.advanceTimersByTimeAsync(HUE_IDENTIFY_SIGNAL_MS));
    expect(blink(other).blocked).toBeNull();
    await act(async () => blink(other).onPress());
    expect(blink(other).busy).toBe(true);
    expect(identifyHueLights).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("says that some blinked where some did, not that none had", () => {
    const failed = (code: string) => blinkStatus(hueBlink({ ...idle, failure: { id: "hue-0", code } }, light, true, t), t);
    expect(failed(HUE_IDENTIFY_STATUS.PARTIAL)).toEqual({ text: "roomMap:view.blinkPartial", warn: true, title: "hue:channelMap.identifyPartial" });
    expect(failed(HUE_IDENTIFY_STATUS.FAILED)).toMatchObject({ text: "roomMap:view.blinkFailed", title: "hue:channelMap.identifyFailed" });
    expect(blinkStatus(hueBlink(idle, light, true, t), t)).toBeNull();
  });

  it("is busy and has failed only for the light it was asked of", () => {
    const failure = { id: "hue-0", code: HUE_IDENTIFY_STATUS.PARTIAL };
    expect(hueBlink({ ...idle, busyId: "hue-0", failure }, light, true, t)).toMatchObject({ busy: true, failure: "hue:channelMap.identifyPartial" });
    expect(hueBlink({ ...idle, busyId: "hue-1", failure: { ...failure, id: "hue-1" } }, light, true, t)).toMatchObject({ busy: false, failure: null });
  });
});
