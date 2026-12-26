import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetPreferencesForTests, __setPreferenceForTests } from "@/features/persistence/preferences";
import type * as telemetry from "@/features/telemetry/hooks/useRuntimeTelemetry";
import { brandRow, hueLight, stripLight, type LightWay } from "@/test/lights";
import { renderWithShellStores } from "@/test/shellProviders";

import { lightsOf, type Light } from "../../model/lights";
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

const strip = (way: LightWay, on = true, id = "strip-1", name: string | null = null): Light => stripLight(way, { on, id, name });
const hue = (way: LightWay, on = true): Light => hueLight(way, { on });
const bar = (lights: readonly Light[]) =>
  renderWithShellStores(<LightsBar />, { lights, lighting: { lightingMode: { kind: "ambilight" } } });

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
    expect(lightingActions.switchLight).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "hue" }), false);
  });

  it("makes a light in trouble one button to its page, and leaves the other its switch", () => {
    const { navigationActions } = bar([strip("notConnected"), hue("lit")]);
    fireEvent.click(screen.getByRole("button", { name: /lights:state\.notConnected/ }));
    expect(navigationActions.goToSection).toHaveBeenCalledWith("devices", "strips", "strip-1");
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    expect(screen.getByRole("switch", { name: "lights:light.hue" })).toBeEnabled();
  });

  it("opens LED Setup for a strip without a layout", () => {
    const { navigationActions } = bar([strip("lit", true, "tv"), strip("noLeds", true, "desk")]);
    fireEvent.click(screen.getByTestId("light-open-desk"));
    expect(navigationActions.openLedSetup).toHaveBeenCalledWith("desk");
  });

  it("gives a single light no switch: the power button is that", () => {
    bar([strip("lit")]);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByTestId("light-hue")).toBeNull();
  });

  it("is not there, and takes no height, without a light", () => {
    bar([]);
    expect(screen.queryByTestId("lights-bar")).toBeNull();
    expect(lightsBarHeightPx([])).toBe(0);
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
    expect(line).toHaveTextContent("Desklights:bar.says(lights:state.notConnected)");
    expect(screen.queryByRole("switch")).toBeNull();

    await act(async () => fireEvent.click(line));
    const list = within(screen.getByRole("dialog"));
    expect(list.getAllByRole("switch")).toHaveLength(2);
    await act(async () => fireEvent.click(list.getByTestId("light-open-desk")));
    expect(navigationActions.goToSection).toHaveBeenCalledWith("devices", "strips", "desk");
    expect(line).toHaveAttribute("aria-expanded", "false");
  });

  it("counts the others in trouble beside the first", () => {
    bar([strip("notConnected", true, "tv", "TV"), strip("lit", true, "desk"), hue("unreachable")]);
    expect(screen.getByTestId("lights-bar-all")).toHaveTextContent("TVlights:bar.saysMore(lights:state.notConnected|1)");
  });

  // It has no way out of that state, so the line would never say anything else.
  it("keeps the line for the lights this build drives, and lists the rest as they are", async () => {
    const others = lightsOf([brandRow(), brandRow("needsUpdate", { id: "later", brand: null })]);
    bar([strip("lit"), ...others]);
    expect(screen.getByTestId("lights-bar-all")).toHaveTextContent("lights:bar.lit(1)");
    await act(async () => fireEvent.click(screen.getByTestId("lights-bar-all")));
    const row = within(screen.getByRole("dialog")).getByTestId("light-bars");
    expect(row).toHaveTextContent("Goveelights:state.notSupported");
    expect(within(row).queryByRole("switch")).toBeNull();

    // With nothing lit it says how the user's own lights stand, wherever they are in the list.
    cleanup();
    bar([...others, hue("off", false)]);
    expect(screen.getByTestId("lights-bar-all")).toHaveTextContent("lights:state.off");
    cleanup();
    bar([...others, hue("connecting")]);
    expect(screen.getByTestId("lights-bar-all")).toHaveTextContent("lights:state.connecting");

    cleanup();
    bar([...others, { ...others[0]!, id: "more" }]);
    expect(screen.getByTestId("lights-bar-all")).toHaveTextContent("lights:state.notSupported");
  });

  // "2 lit" in green, while a light the user chose had gone dark.
  it("names a chosen light still on its way before it counts the lit ones", () => {
    const { setLights } = bar([strip("lit", true, "tv"), strip("off", false, "desk"), hue("connecting")]);
    const line = screen.getByTestId("lights-bar-all");
    expect(line).toHaveTextContent("lights:light.huelights:bar.says(lights:state.connecting)");
    // The launch looks at all of them: no one of them is the news.
    setLights([strip("connecting", true, "tv"), strip("connecting", false, "desk"), hue("connecting")]);
    expect(line).toHaveTextContent("lights:bar.count(3)lights:state.connecting");
  });

  // It locks every mode while it is chosen: Hue could not be lit alone from here.
  it("keeps the switch of a strip without a layout beside a light that works", () => {
    const { lightingActions, navigationActions, setLights } = bar([strip("noLeds"), hue("ready")]);
    fireEvent.click(screen.getByTestId("light-open-strip-1"));
    expect(navigationActions.openLedSetup).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("switch", { name: "lights:light.strip" }));
    expect(lightingActions.switchLight).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "strip-1" }), false);

    // Alone it has nothing to be let go of for: the power button is its switch.
    setLights([strip("noLeds")]);
    expect(screen.queryByRole("switch")).toBeNull();
  });

  // Hue switched off, the strip forgotten: every press was refused, and nothing here turned Hue on.
  it("gives a single light found off its switch, which stays once it is used", () => {
    const { lightingActions, setLights } = bar([hue("off", false)]);
    fireEvent.click(screen.getByRole("switch", { name: "lights:light.hue" }));
    expect(lightingActions.switchLight).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "hue" }), true);
    setLights([hue("lit")]);
    expect(screen.getByRole("switch", { name: "lights:light.hue" })).toBeChecked();
  });

  it("moves focus to what takes the place of a switch", () => {
    const { setLights } = bar([strip("lit"), hue("lit")]);
    screen.getByTestId("light-switch-strip-1").focus();
    setLights([strip("notConnected"), hue("lit")]);
    expect(screen.getByTestId("light-open-strip-1")).toHaveFocus();
    setLights([strip("lit"), hue("lit")]);
    expect(screen.getByTestId("light-switch-strip-1")).toHaveFocus();

    // Not one the user is elsewhere from.
    act(() => screen.getByTestId("light-switch-hue").focus());
    setLights([strip("notConnected"), hue("lit"), strip("lit", true, "x")].slice(0, 2));
    expect(screen.getByTestId("light-open-strip-1")).not.toHaveFocus();
  });

  it("counts the lit ones when nothing is wrong", () => {
    bar([strip("lit", true, "tv"), strip("lit", true, "desk"), hue("off", false)]);
    expect(screen.getByTestId("lights-bar-all")).toHaveTextContent("lights:bar.lit(2)");
  });

  it("asks for no rate unless stats for nerds are on and a light is lit", () => {
    const { setLights } = bar([strip("lit"), hue("lit")]);
    expect(useRuntimeTelemetryMock).not.toHaveBeenCalled();
    act(() => __setPreferenceForTests("showNerdStats", true));
    expect(within(screen.getByTestId("light-strip-1")).getByTestId("live-stats")).toHaveTextContent("lights:stats.rate(30)");
    expect(screen.getAllByTestId("live-stats")).toHaveLength(1);

    setLights([strip("off", false), hue("ready")]);
    expect(screen.queryByTestId("live-stats")).toBeNull();
  });
});
