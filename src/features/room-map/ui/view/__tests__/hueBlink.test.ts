import type { TFunction } from "i18next";
import { describe, expect, it, vi } from "vitest";

import { HUE_IDENTIFY_STATUS } from "@/shared/contracts/hue";

import type { HueIdentify } from "../../../state/useHueIdentify";
import { hueBlink } from "../hueBlink";

const t = ((key: string) => key) as unknown as TFunction;
const idle: HueIdentify = { busyId: null, failure: null, identify: vi.fn<HueIdentify["identify"]>() };
const light = { id: "hue-0", lightIds: ["l-a"], ghost: false };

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

  // A stream still starting, or one that does not carry the light: only the press can tell.
  it("says a stream could not reach the light, and lets it be tried again", () => {
    const failure = { id: "hue-0", code: HUE_IDENTIFY_STATUS.BLOCKED_STREAMING };
    expect(hueBlink({ ...idle, failure }, light, true, t)).toMatchObject({ blocked: null, failure: "hue:channelMap.identifyBlocked" });
  });

  it("is busy and has failed only for the light it was asked of", () => {
    const failure = { id: "hue-0", code: HUE_IDENTIFY_STATUS.PARTIAL };
    expect(hueBlink({ ...idle, busyId: "hue-0", failure }, light, true, t)).toMatchObject({ busy: true, failure: "hue:channelMap.identifyPartial" });
    expect(hueBlink({ ...idle, busyId: "hue-1", failure: { ...failure, id: "hue-1" } }, light, true, t)).toMatchObject({ busy: false, failure: null });
  });
});
