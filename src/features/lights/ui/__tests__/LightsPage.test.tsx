import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LightingModeConfig } from "@/shared/contracts/mode";
import type { ShellState } from "@/shared/contracts/shell";
import type { LocalSink } from "@/features/device/localSink";
import { readStoredScenes } from "@/features/scenes/model/sceneLibrary";
import { __resetScenesForTests } from "@/features/scenes/state/scenesStore";
import { __resetRuntimeHealthForTests } from "@/features/telemetry/runtimeHealthSource";
import { hueRow, stripRow, type LightWay } from "@/test/lights";
import type { RuntimeHealth } from "@/shared/contracts/telemetry";
import { lightsOf } from "../../model/lights";
import { LightsPage as Page, type LightsPageProps } from "../LightsPage";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";

const { shellStateRef, saveMock, telemetryMock, healthListeners } = vi.hoisted(() => ({
  shellStateRef: { current: {} as Partial<ShellState> },
  saveMock: vi.fn(),
  telemetryMock: vi.fn(),
  healthListeners: [] as Array<(health: RuntimeHealth) => void>,
}));

vi.mock("@/features/telemetry/telemetryApi", () => ({
  getFullTelemetrySnapshot: () => telemetryMock(),
}));

vi.mock("@/features/telemetry/runtimeHealthEventsApi", () => ({
  listenRuntimeHealth: (listener: (health: RuntimeHealth) => void) => {
    healthListeners.push(listener);
    return Promise.resolve(() => {});
  },
}));

beforeEach(() => {
  healthListeners.length = 0;
  __resetRuntimeHealthForTests();
  // The seeded scenes, already read: a first read landing after a test would re-render outside act.
  __resetScenesForTests(readStoredScenes(undefined));
});

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: () => Promise.resolve(shellStateRef.current),
    save: (partial: Partial<ShellState>) => {
      saveMock(partial);
      return Promise.resolve();
    },
    onSaved: () => () => undefined,
  },
}));

const language = vi.hoisted(() => ({ current: "en" }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: language.current },
    t: (key: string, opts?: Record<string, unknown>) => {
      const dict: Record<string, string> = {
        "lights:mode.off.title": "Off",
        "common:mode.options.off": "Off",
        "common:mode.options.ambilight": "Ambilight",
        "common:mode.options.solid": "Solid",
        "common:mode.options.effect": "Effect",
        "lights:mode.ambilight.title": "Ambilight",
        "lights:mode.ambilight.subtitle": "Follows the screen",
        "lights:mode.solid.title": "Solid",
        "lights:signal.linkBudget.constrained":
          "USB carries at most {{fps}} fps to this strip ({{baud}} baud).",
        "lights:signal.linkBudget.hint": "For smoother light, use WLED or a shorter strip.",
        "lights:dock.title": "Lights",
        "lights:light.strip": "Strip",
        "lights:light.wled": "WLED",
        "lights:light.hue": "HUE",
        "lights:state.lit": "Lit",
        "lights:state.ready": "Ready",
        "lights:state.notConnected": "Not connected",
        "lights:dock.rows.usbType": "CH340",
        "roomMap:hueZones.defaultName": "Zone {{N}}",
        "lights:scenes.suggested.movie": "Movie",
        "lights:scenes.suggested.game": "Game",
        "lights:scenes.suggested.warmEvening": "Warm evening",
        "lights:scenes.suggested.reading": "Reading",
        "lights:scenes.suggested.fireplace": "Fireplace",
        "lights:scenes.suggested.aurora": "Aurora",
        "common:mode.brightness": "Brightness",
        "common:mode.solidColor": "Solid color",
        "common:ui.colorPicker.hexLabel": "HEX",
        "common:ui.colorPicker.rootAriaLabel": "Color picker",
        "common:ui.colorPicker.hueLabel": "Hue",
        "common:ui.colorPicker.svLabel": "Saturation and value",
        "common:ui.colorPicker.recentColors": "Recent",
        "common:ui.colorPicker.recentItemAriaLabel": "Recent colour {{hex}}",
      };

      let value = dict[key] ?? key;
      if (opts) {
        for (const [k, v] of Object.entries(opts)) {
          value = value.replace(`{{${k}}}`, String(v));
        }
      }
      return value;
    },
  }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));

type Facts = Omit<LightsPageProps, "lights"> & {
  /** What the strip is connected on. */
  localSink: LocalSink | null;
  /** The outputs whose light is switched on. */
  switchedOn: readonly HueRuntimeTarget[];
  hueStreaming: boolean;
  hueReconnecting?: boolean;
  hueStreamFailed?: boolean;
};

/** The page beside the lights Rust would list for the same facts. */
function LightsPage({ localSink, hueStreaming, hueReconnecting = false, hueStreamFailed = false, switchedOn, ...props }: Facts) {
  const { hueConfigured, hueProbeVerdict = null, hueReachable = true } = props;
  const lit = props.mode.kind !== "off";
  const wled = localSink?.transport === "wled";
  const stripWay: LightWay =
    localSink === null
      ? "notConnected"
        : !switchedOn.includes("usb")
          ? "off"
          : wled && localSink.reachable === false
            ? "unreachable"
            : lit
              ? "lit"
              : "ready";
  const strip = stripRow(stripWay, {
    on: switchedOn.includes("usb"),
    brand: wled ? "wled" : "lumasync",
    address: localSink?.id ?? "COM3",
    deviceName: localSink?.transport === "serial" ? (localSink.product ?? null) : null,
  });
  const hueWay: LightWay = hueStreaming
    ? "lit"
    : hueReconnecting || hueReachable || hueProbeVerdict === null
      ? hueStreamFailed
        ? "streamStopped"
        : switchedOn.includes("hue")
          ? "ready"
          : "off"
      : hueProbeVerdict === "credentialRejected"
        ? "repair"
        : "unreachable";
  const hue = hueRow(hueWay, {
    on: switchedOn.includes("hue"),
    ...(hueReconnecting ? { state: "silent" as const, reason: null } : {}),
  });
  const lights = lightsOf(hueConfigured ? [strip, hue] : [strip]).map((light) => (light.kind === "hue" ? light : { ...light, leds: 164 }));
  return <Page {...props} lights={lights} />;
}

describe("LightsPage", () => {
  it("updates solid payload when color is changed in solid mode", async () => {
    const onModeChange = vi.fn();

    function Harness() {
      const [mode, setMode] = useState<LightingModeConfig>({
        kind: "solid",
        solid: { r: 255, g: 255, b: 255, brightness: 1 },
      });

      return (
        <LightsPage
          mode={mode}
          switchedOn={["usb"]}
          localOutputConnected={true}
          localSink={{ transport: "serial", id: "/dev/cu.usbserial-1420" }}
          hueConfigured={false}
          hueStreaming={false}
          onModeChange={(nextMode) => {
            setMode(nextMode);
            onModeChange(nextMode);
          }}
          onSwitchLight={vi.fn()}
        />
      );
    }

    render(<Harness />);

    fireEvent.change(screen.getByLabelText("Brightness"), {
      target: { value: "35" },
    });
    // Solid colour picker migrated from native <input type="color">
    // to the SVG-native HsvColorPicker. Drive the change through the picker's
    // hex text input — value setter + Enter triggers commitHexDraft.
    const hexInput = screen.getByLabelText("HEX");
    fireEvent.change(hexInput, { target: { value: "#00ff00" } });
    fireEvent.keyDown(hexInput, { key: "Enter" });

    await waitFor(() => {
      expect(onModeChange).toHaveBeenLastCalledWith({
        kind: "solid",
        solid: { r: 0, g: 255, b: 0, brightness: 0.35, painted: {} },
      } satisfies LightingModeConfig);
    });
  });

  it("switches Hue on by its own switch", async () => {
    const user = userEvent.setup();
    const onSwitchLight = vi.fn();

    render(
      <LightsPage
        mode={{ kind: "off" }}
        switchedOn={["usb"]}
        localOutputConnected={true}
        localSink={{ transport: "serial", id: "/dev/cu.usbserial-1420" }}
        hueConfigured={true}
        hueStreaming={false}
        onModeChange={vi.fn()}
        onSwitchLight={onSwitchLight}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "HUE" }));

    expect(onSwitchLight).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "hue" }), true);
  });
});

