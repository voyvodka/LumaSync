import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { hueCredentialEvents } from "@/features/hue/hueCredentialEvents";
import type * as lightCommands from "@/features/lights/state/lightCommands";
import { useFinishedHueOn, type FinishedHueInput } from "../useFinishedHueOn";

const { retryOneLight } = vi.hoisted(() => ({
  retryOneLight: vi.fn<typeof lightCommands.retryOneLight>(async () => "LIGHT_RETRYING"),
}));
vi.mock("@/features/lights/state/lightCommands", () => ({ retryOneLight }));

function mount(initial: Partial<FinishedHueInput> = {}) {
  const switchLights = vi.fn<FinishedHueInput["switchLights"]>(async () => {});
  const input: FinishedHueInput = { ready: true, hueConfigured: false, hueIsOn: false, switchLights, ...initial };
  const view = renderHook((props: FinishedHueInput) => useFinishedHueOn(props), { initialProps: input });
  const set = (patch: Partial<FinishedHueInput>) => view.rerender({ ...input, ...patch });
  return { view, set, switchLights };
}

const paired = () => hueCredentialEvents.emit({ reason: "paired" });

beforeEach(() => retryOneLight.mockClear());

describe("useFinishedHueOn", () => {
  // Finishing Hue setup never switched it on, so a Hue-only user had nothing to run a mode on.
  it("switches Hue on once its setup is finished, and nothing else", () => {
    const { set, switchLights } = mount();
    paired();
    expect(switchLights, "a first pairing has no area yet").not.toHaveBeenCalled();
    set({ hueConfigured: true });
    expect(switchLights).toHaveBeenCalledExactlyOnceWith({ hue: true });
  });

  it("does the same for a setup that was left half done in an earlier session", () => {
    const { set, switchLights } = mount();
    set({ hueConfigured: true });
    expect(switchLights).toHaveBeenCalledExactlyOnceWith({ hue: true });
  });

  it("leaves a Hue that was set up at launch as it is saved", () => {
    const { set, switchLights } = mount({ ready: false, hueConfigured: true });
    set({ ready: true, hueConfigured: true });
    expect(switchLights).not.toHaveBeenCalled();
  });

  it("has nothing to do for one that is on already", () => {
    const { set, switchLights } = mount({ hueIsOn: true });
    set({ hueConfigured: true, hueIsOn: true });
    paired();
    expect(switchLights).not.toHaveBeenCalled();
  });

  it("waits for the launch before anything counts as finished", () => {
    const { set, switchLights } = mount({ ready: false });
    set({ ready: false, hueConfigured: true });
    paired();
    expect(switchLights).not.toHaveBeenCalled();
  });

  it("switches Hue on when a bridge that is set up is paired again", () => {
    const { switchLights } = mount({ hueConfigured: true });
    paired();
    expect(switchLights).toHaveBeenCalledExactlyOnceWith({ hue: true });
  });

  // The list of a bridge without an area clears the saved one; the switch the user turned off came back on.
  it("only tries Hue again when its area comes back", () => {
    const { set, switchLights } = mount({ hueConfigured: true });
    set({ hueConfigured: false });
    set({ hueConfigured: true });
    expect(retryOneLight).toHaveBeenCalledExactlyOnceWith("hue");
    expect(switchLights).not.toHaveBeenCalled();
  });

  it("switches on the area of another bridge that was paired in between", () => {
    const { set, switchLights } = mount({ hueConfigured: true });
    set({ hueConfigured: false });
    paired();
    set({ hueConfigured: true });
    expect(switchLights).toHaveBeenCalledExactlyOnceWith({ hue: true });
    expect(retryOneLight).not.toHaveBeenCalled();
  });

  it("does nothing when only the area changes, or once it is gone", () => {
    const { view, switchLights } = mount({ hueConfigured: true });
    hueCredentialEvents.emit({ reason: "area-selected" });
    view.unmount();
    paired();
    expect(switchLights).not.toHaveBeenCalled();
  });
});
