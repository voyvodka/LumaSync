import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as captured from "@/features/calibration/state/useCapturedDisplays";
import { __resetPreferencesForTests, __setPreferenceForTests } from "@/features/persistence/preferences";
import type * as telemetry from "@/features/telemetry/hooks/useRuntimeTelemetry";
import type { DisplayInfo } from "@/shared/contracts/display";
import type { LightRow } from "@/shared/contracts/lights";
import { hueLight, stripLight, type LightWay } from "@/test/lights";

import type { Light } from "../../model/lights";
import { OutputsRail, type OutputsRailProps } from "../OutputsRail";

const { displaysMock, telemetryMock } = vi.hoisted(() => ({
  displaysMock: vi.fn<typeof captured.useCapturedDisplays>(),
  telemetryMock: vi.fn<typeof telemetry.useRuntimeTelemetry>(),
}));

vi.mock("@/features/calibration/state/useCapturedDisplays", () => ({
  useCapturedDisplays: () => displaysMock(),
  useChooseCapturedDisplay: () => () => {},
}));
vi.mock("@/features/telemetry/hooks/useRuntimeTelemetry", () => ({ useRuntimeTelemetry: () => telemetryMock() }));
vi.mock("react-i18next", () => {
  const t = (key: string, values?: Record<string, unknown>) => (values ? `${key}(${Object.values(values).join("|")})` : key);
  return {
    useTranslation: () => ({ t, i18n: { language: "en" } }),
    Trans: ({ values }: { values: Record<string, unknown> }) => Object.values(values).join(" · "),
  };
});
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: { load: () => Promise.resolve({}), save: () => Promise.resolve(), onSaved: () => () => {} },
}));

const strip = (id: string, way: LightWay, patch: Partial<LightRow> = {}): Light =>
  ({ ...stripLight(way, { id, deviceName: "CH340 USB Serial", ...patch }), leds: 164 });
const hue = (way: LightWay): Light => hueLight(way);
const display = (id: string, label: string): DisplayInfo => ({
  id, label, isPrimary: id === "left", builtIn: false, width: 2560, height: 1440, x: 0, y: 0, scaleFactor: 1,
});
const screens = (...displays: DisplayInfo[]) =>
  displaysMock.mockReturnValue({ displays, selected: displays[0] ?? null, followsMain: false, missing: null });

function rail(props: Partial<OutputsRailProps> = {}) {
  const onOpenLight = vi.fn<NonNullable<OutputsRailProps["onOpenLight"]>>();
  render(
    <OutputsRail
      lights={[strip("strip-1", "lit"), hue("lit")]}
      mode="ambilight"
      roomAware={null}
      isModeTransitioning={false}
      onSwitchLight={() => {}}
      onOpenLight={onOpenLight}
      {...props}
    />,
  );
  return { onOpenLight };
}

beforeEach(() => {
  __resetPreferencesForTests();
  screens(display("left", "Left"), display("tv", "TV"));
  telemetryMock.mockReset().mockReturnValue({ fps: 29.6, latencyMs: 4.2, health: "ok", timestamp: 0 });
});

describe("the outputs", () => {
  it("have no row, and no screen to follow, without a light", () => {
    rail({ lights: [] });
    expect(screen.queryAllByRole("listitem")).toEqual([]);
    expect(screen.queryByTestId("followed-screen")).toBeNull();
  });

  // Every strip read the name and the LED count of the one that is connected.
  it("say what each of many lights is connected as, and open the one in trouble", () => {
    const desk = strip("desk", "notConnected", { name: "Desk", deviceName: null });
    const shelf = { ...strip("shelf", "ready", { brand: "wled", name: "Shelf", address: "192.168.1.57" }), leds: 30 };
    const { onOpenLight } = rail({ lights: [strip("tv", "lit", { name: "TV" }), desk, shelf, hue("lit")] });
    expect(screen.getByTestId("output-row-tv")).toHaveTextContent("TV CH340 USB Serial");
    expect(screen.getByTestId("output-row-tv")).toHaveTextContent("lights:dock.rows.leds(164)");
    expect(screen.getByTestId("output-row-shelf")).toHaveTextContent("Shelf 192.168.1.57");
    expect(screen.getByTestId("output-row-shelf")).toHaveTextContent("lights:dock.rows.leds(30)");
    expect(screen.getByTestId("output-row-desk")).toHaveTextContent(/^Desklights:state\.notConnected›$/);

    fireEvent.click(within(screen.getByTestId("output-row-desk")).getByRole("button"));
    expect(onOpenLight).toHaveBeenCalledWith(desk);
  });
});

describe("the switches", () => {
  const shelf = strip("shelf", "off", { name: "Shelf" });
  const onOff = () => screen.getAllByRole("switch").map((each) => `${each.getAttribute("aria-label")} ${each.getAttribute("aria-checked")}`);

  // Two strips shared the switch of their output: the one that was off had nothing to press.
  it("are one for each light, told apart by their names, and say which one was pressed", () => {
    const onSwitchLight = vi.fn<OutputsRailProps["onSwitchLight"]>();
    rail({ lights: [strip("desk", "lit", { name: "Desk" }), shelf, hue("lit")], onSwitchLight });
    expect(onOff()).toEqual(["Desk true", "Shelf false", "lights:light.hue true"]);

    fireEvent.click(screen.getByRole("switch", { name: "Shelf" }));
    fireEvent.click(screen.getByRole("switch", { name: "Desk" }));
    expect(onSwitchLight.mock.calls.map(([light, on]) => [light.id, on])).toEqual([["shelf", true], ["desk", false]]);
  });

  it("are counted from two lights on, and not of one", () => {
    rail({ lights: [strip("desk", "lit", { name: "Desk" }), shelf] });
    expect(screen.getByRole("heading")).toHaveTextContent("lights:dock.title lights:dock.count(1|2)");
  });

  it("have no count beside a single light", () => {
    rail({ lights: [strip("strip-1", "lit")] });
    expect(screen.getByRole("heading")).toHaveTextContent(/^lights:dock\.title$/);
    expect(onOff()).toEqual(["lights:light.strip true"]);
  });
});

describe("the followed screen", () => {
  it.each(["ambilight", "off"] as const)("stands at the foot in %s", (mode) => {
    rail({ mode });
    expect(within(screen.getByTestId("followed-screen")).getByRole("button")).toHaveTextContent("Left");
  });

  it.each(["solid", "effect"] as const)("is away in %s, which follows none", (mode) => {
    rail({ mode });
    expect(screen.queryByTestId("followed-screen")).toBeNull();
  });

  it("is away with one screen: there is nothing to choose", () => {
    screens(display("left", "Left"));
    rail();
    expect(screen.queryByTestId("followed-screen")).toBeNull();
  });
});

describe("stats for nerds", () => {
  const stats = () => screen.queryAllByTestId("live-stats");
  const RATE = "lights:stats.rate(30) · lights:stats.latency(4)";

  it("are off until asked for, and then ask for nothing", () => {
    rail();
    expect(stats()).toEqual([]);
    expect(telemetryMock).not.toHaveBeenCalled();
  });

  it("stand once, beside the screen the frames come from", () => {
    act(() => __setPreferenceForTests("showNerdStats", true));
    rail();
    expect(stats()).toHaveLength(1);
    expect(screen.getByTestId("followed-screen")).toHaveTextContent(RATE);
  });

  it("stand beside the first lit light where no screen is named", () => {
    act(() => __setPreferenceForTests("showNerdStats", true));
    rail({ mode: "effect", lights: [strip("desk", "ready"), strip("tv", "lit"), hue("lit")] });
    expect(stats()).toHaveLength(1);
    expect(screen.getByTestId("output-row-tv")).toHaveTextContent(RATE);
  });

  it("poll nothing while no light is lit", () => {
    act(() => __setPreferenceForTests("showNerdStats", true));
    rail({ mode: "off", lights: [strip("strip-1", "ready")] });
    expect(telemetryMock).not.toHaveBeenCalled();
  });

  // Hue alone aims at 20 fps and a still screen captures a few: the number alone says nothing is wrong.
  it("say in words that the output falls behind, never for a low number alone", () => {
    act(() => __setPreferenceForTests("showNerdStats", true));
    telemetryMock.mockReturnValue({ fps: 19.6, latencyMs: null, health: "ok", timestamp: 0 });
    rail();
    expect(stats()[0]).toHaveTextContent("lights:stats.rate(20)");

    telemetryMock.mockReturnValue({ fps: 12, latencyMs: null, health: "behind", timestamp: 0 });
    rail({ mode: "effect" });
    expect(stats()[1]).toHaveTextContent("lights:stats.rateLow(12)");
    expect(stats()[1]).toHaveAttribute("data-health", "behind");
  });
});
