import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { lightAdded } from "@/features/lights/state/lightAdded";
import { stripLight } from "@/test/lights";

import { useLedSetupPrompt, type LedSetupPromptInput } from "../useLedSetupPrompt";

const desk = stripLight("lit", { id: "desk" });
const shelf = stripLight("oneColour", { id: "shelf" });
const START: LedSetupPromptInput = { lights: [desk], onLedSetup: false };
const ADDED: LedSetupPromptInput = { ...START, lights: [desk, shelf] };

const mount = (initial: LedSetupPromptInput) =>
  renderHook((props: LedSetupPromptInput) => useLedSetupPrompt(props), { initialProps: initial });
const userAdds = (id = "shelf") => act(() => lightAdded.emit({ id, before: [] }));

describe("useLedSetupPrompt", () => {
  // The first strip's layout used to answer for every one after it.
  it("names a second strip that was added, though the first has its layout", () => {
    const hook = mount(START);
    expect(hook.result.current).toBeNull();
    userAdds();
    hook.rerender(ADDED);
    expect(hook.result.current).toBe("shelf");
  });

  // It once keyed on a strip being connected, which a launch does every time.
  it("stays quiet for a strip nobody just added, and for one that has its layout", () => {
    const hook = mount(ADDED);
    expect(hook.result.current).toBeNull();
    userAdds("desk");
    expect(hook.result.current).toBeNull();
  });

  it("goes once LED Setup is opened, and does not come back", () => {
    const hook = mount(ADDED);
    userAdds();
    hook.rerender({ ...ADDED, onLedSetup: true });
    expect(hook.result.current).toBeNull();
    hook.rerender(ADDED);
    expect(hook.result.current).toBeNull();
  });

  it("goes when the strip is unplugged or forgotten", () => {
    const hook = mount(ADDED);
    userAdds();
    hook.rerender({ ...ADDED, lights: [desk, stripLight("notConnected", { id: "shelf" })] });
    expect(hook.result.current).toBeNull();
    hook.rerender(START);
    expect(hook.result.current).toBeNull();
  });
});
