import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetPreferencesForTests, __setPreferenceForTests } from "@/features/persistence/preferences";
import type * as telemetry from "@/features/telemetry/hooks/useRuntimeTelemetry";
import { renderWithShellStores } from "@/test/shellProviders";

import type { LightState } from "../../model/lightState";
import type { Light } from "../../model/lights";
import { LightsBar, lightsBarHeightPx } from "../LightsBar";

const { useRuntimeTelemetryMock } = vi.hoisted(() => ({
  useRuntimeTelemetryMock: vi.fn<typeof telemetry.useRuntimeTelemetry>(),
}));

vi.mock("@/features/telemetry/hooks/useRuntimeTelemetry", () => ({
  useRuntimeTelemetry: () => useRuntimeTelemetryMock(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (values ? `${key}(${Object.values(values).join("|")})` : key),
  }),
}));
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: { load: () => Promise.resolve({}), save: () => Promise.resolve(), onSaved: () => () => {} },
}));

const strip = (state: LightState, on = true, id = "strip-1", name: string | null = null): Light => ({
  id,
  kind: "usb",
  name,
  state,
  on,
  target: "usb",
  page: "strips",
});
const hue = (state: LightState, on = true): Light => ({ id: "hue", kind: "hue", name: null, state, on, target: "hue", page: "hue" });
const bar = (lights: readonly Light[]) =>
  renderWithShellStores(<LightsBar />, { lights, lighting: { outputTargets: ["usb", "hue"], lightingMode: { kind: "ambilight" } } });

beforeEach(() => {
  __resetPreferencesForTests();
  useRuntimeTelemetryMock.mockReturnValue({ fps: 29.6, latencyMs: 4, health: "ok", timestamp: 0 });
});
afterEach(() => vi.clearAllMocks());

describe("LightsBar", () => {
  it("names each light with its word and its switch", () => {
    const { lightingActions } = bar([strip("lit"), hue("lit")]);
    expect(screen.getByTestId("light-strip-1")).toHaveTextContent("lights:light.striplights:state.lit");
    fireEvent.click(screen.getByRole("switch", { name: "lights:light.hue" }));
    expect(lightingActions.changeOutputTargets).toHaveBeenCalledWith(["usb"]);
  });

  it("makes a light in trouble one button to its page, and holds the last one that lights", () => {
    const { navigationActions } = bar([strip("notConnected"), hue("lit")]);
    fireEvent.click(screen.getByRole("button", { name: /lights:state\.notConnected/ }));
    expect(navigationActions.goToSection).toHaveBeenCalledWith("devices", "strips");
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    expect(screen.getByRole("switch", { name: "lights:light.hue" })).toBeDisabled();
  });

  it("opens LED Setup for a strip without a layout", () => {
    const { navigationActions } = bar([strip("noLeds")]);
    fireEvent.click(screen.getByRole("button"));
    expect(navigationActions.openLedSetup).toHaveBeenCalled();
  });

  it("gives a single light no switch: the power button is that", () => {
    bar([strip("lit"), hue("notSetUp")]);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByTestId("light-hue")).toBeNull();
  });

  it("is not there, and takes no height, without a light", () => {
    bar([strip("notSetUp"), hue("notSetUp")]);
    expect(screen.queryByTestId("lights-bar")).toBeNull();
    expect(lightsBarHeightPx([strip("notSetUp"), hue("notSetUp")])).toBe(0);
    expect(lightsBarHeightPx([strip("notConnected")])).toBe(48);
  });

  // Every window size had them side by side for two; a third no longer fits at 320 px.
  it("says many lights in one line that names the trouble, and lists them with their switches", async () => {
    const { navigationActions } = bar([
      strip("lit", true, "tv", "TV"),
      strip("notConnected", true, "desk", "Desk"),
      hue("off", false),
    ]);
    const line = screen.getByTestId("lights-bar-all");
    expect(line).toHaveTextContent("lights:bar.count(3)");
    expect(line).toHaveTextContent("lights:bar.fault(Desk|lights:state.notConnected|0)");
    expect(screen.queryByRole("switch")).toBeNull();

    await act(async () => fireEvent.click(line));
    const list = within(screen.getByRole("dialog"));
    expect(list.getAllByRole("switch")).toHaveLength(2);
    await act(async () => fireEvent.click(list.getByTestId("light-desk")));
    expect(navigationActions.goToSection).toHaveBeenCalledWith("devices", "strips");
    expect(line).toHaveAttribute("aria-expanded", "false");
  });

  it("counts the lit ones when nothing is wrong", () => {
    bar([strip("lit", true, "tv"), strip("lit", true, "desk"), hue("off", false)]);
    expect(screen.getByTestId("lights-bar-all")).toHaveTextContent("lights:bar.lit(2)");
  });

  it("asks for no rate unless stats for nerds are on and a light is lit", () => {
    const { setLights } = bar([strip("lit"), hue("lit")]);
    expect(useRuntimeTelemetryMock).not.toHaveBeenCalled();
    act(() => __setPreferenceForTests("showNerdStats", true));
    expect(within(screen.getByTestId("light-strip-1")).getByTestId("lights-bar-rate")).toHaveTextContent("lights:bar.rate(30)");
    expect(screen.getAllByTestId("lights-bar-rate")).toHaveLength(1);

    setLights([strip("off", false), hue("ready")]);
    expect(screen.queryByTestId("lights-bar-rate")).toBeNull();
  });
});
