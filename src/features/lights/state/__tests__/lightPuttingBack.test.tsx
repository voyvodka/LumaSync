import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ForgetLightStatusCode } from "@/shared/contracts/lights";
import { lightsNow } from "@/test/lights";

import type * as lightsApi from "../../lightsApi";
import { forgetOneLight } from "../lightCommands";
import { useLightPuttingBackNotice } from "../lightPuttingBack";

const mocks = vi.hoisted(() => ({
  getLights: vi.fn<typeof lightsApi.getLights>(),
  forgetLight: vi.fn<typeof lightsApi.forgetLight>(),
}));
vi.mock("../../lightsApi", () => mocks);
vi.mock("@/features/shell/windowVisibility", () => ({ isWindowVisible: () => true, subscribeWindowVisible: () => () => {} }));

const answers = (code: ForgetLightStatusCode) =>
  mocks.forgetLight.mockResolvedValue({ status: { code, message: "", details: null }, snapshot: lightsNow() });

beforeEach(() => vi.clearAllMocks());

describe("a light that is forgotten and still being put back", () => {
  it.each([
    ["LIGHT_FORGET_PARTIAL", "Lamp"],
    ["LIGHT_FORGOTTEN", null],
    ["LIGHT_NOT_SAVED", null],
  ] as const)("after %s the shell says so: %s", async (code, said) => {
    answers(code);
    const { result } = renderHook(useLightPuttingBackNotice);
    await act(async () => expect(await forgetOneLight("lamp", "Lamp")).toBe(code));
    expect(result.current).toBe(said);
  });
});
