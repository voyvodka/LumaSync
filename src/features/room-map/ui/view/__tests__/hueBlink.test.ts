import type { TFunction } from "i18next";
import { describe, expect, it, vi } from "vitest";

import { HUE_IDENTIFY_STATUS } from "@/shared/contracts/hue";

import type { HueIdentify } from "../../../state/useHueIdentify";
import { hueBlink } from "../hueBlink";

const t = ((key: string) => key) as unknown as TFunction;
const idle: HueIdentify = { busyId: null, failure: null, identify: vi.fn<HueIdentify["identify"]>() };
const light = { id: "hue-0", lightIds: ["l-a"], ghost: false };
const ready = { canIdentify: true, hueStreaming: false };

describe("hueBlink", () => {
  it("blinks the light's own bulbs when nothing is in the way", () => {
    const blink = hueBlink(idle, light, ready, t);
    expect(blink.blocked).toBeNull();
    blink.onPress();
    expect(idle.identify).toHaveBeenCalledWith("hue-0", ["l-a"]);
  });

  it("gives the reason nearest the light first", () => {
    const blocked = (target: typeof light, state = ready) => hueBlink(idle, target, state, t).blocked;
    const none = { canIdentify: false, hueStreaming: true };
    expect(blocked({ ...light, ghost: true }, none)).toBe("roomMap:inspector.hueGhostShort");
    expect(blocked({ ...light, lightIds: [] }, none)).toBe("roomMap:view.identifyUnmatched");
    expect(blocked(light, none)).toBe("roomMap:view.identifyUnavailable");
    expect(blocked(light, { ...none, canIdentify: true })).toBe("hue:channelMap.identifyBlocked");
  });

  it("is busy and has failed only for the light it was asked of", () => {
    const failure = { id: "hue-0", code: HUE_IDENTIFY_STATUS.PARTIAL };
    expect(hueBlink({ ...idle, busyId: "hue-0", failure }, light, ready, t)).toMatchObject({ busy: true, failure: "hue:channelMap.identifyPartial" });
    expect(hueBlink({ ...idle, busyId: "hue-1", failure: { ...failure, id: "hue-1" } }, light, ready, t)).toMatchObject({ busy: false, failure: null });
  });
});
