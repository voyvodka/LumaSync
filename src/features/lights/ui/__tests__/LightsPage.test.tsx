import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MODE_GUARD_REASONS } from "@/features/mode/state/modeGuard";
import type { LightingModeConfig } from "@/shared/contracts/mode";
import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";
import type { LocalSink } from "@/features/device/localSink";
import type { HueProbeVerdict } from "@/features/hue/state/useHueBridgeReachability";
import { readStoredScenes } from "@/features/scenes/model/sceneLibrary";
import { __resetScenesForTests } from "@/features/scenes/state/scenesStore";
import { __resetRuntimeHealthForTests } from "@/features/telemetry/runtimeHealthSource";
import { hueRow, stripRow, type LightWay } from "@/test/lights";
import { NO_RUNTIME_HEALTH_ISSUES, type RuntimeHealth } from "@/shared/contracts/telemetry";
import { lightsOf, type Light } from "../../model/lights";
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

function pushHealth(health: Partial<RuntimeHealth>) {
  act(() => {
    for (const listener of healthListeners) listener({ ...NO_RUNTIME_HEALTH_ISSUES, ...health });
  });
}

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
          "USB link limit — at {{baud}} baud this strip carries about {{fps}} fps.",
        "lights:signal.linkBudget.hint": "Shorten the strip or output over WLED.",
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
  const { hueConfigured, hueProbeVerdict = null, hueReachable = true, modeLockReason } = props;
  const lit = props.mode.kind !== "off";
  const wled = localSink?.transport === "wled";
  const stripWay: LightWay =
    localSink === null
      ? "notConnected"
      : modeLockReason !== null
        ? "noLeds"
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
  it("asks for a re-pair when a paired bridge rejects the key", () => {
    render(
      <LightsPage
        mode={{ kind: "off" }}
        switchedOn={["usb"]}
        localOutputConnected={true}
        localSink={{ transport: "serial", id: "/dev/cu.usbserial-1420" }}
        hueConfigured={true}
        hueReachable={false}
        hueProbeVerdict="credentialRejected"
        hueStreaming={false}
        modeLockReason={null}
        onModeChange={vi.fn()}
        onSwitchLight={vi.fn()}
      />,
    );

    expect(screen.getByText("lights:state.repair")).toBeInTheDocument();
  });

  // The dock row read "DTLS 20 Hz" beside a green dot for as long as the
  // bridge stayed unreachable, because it only knew the target was active.
  it("names a retrying Hue session instead of quoting the stream rate", () => {
    render(
      <LightsPage
        mode={{ kind: "ambilight" }}
        switchedOn={["hue"]}
        localOutputConnected={false}
        localSink={null}
        hueConfigured={true}
        hueReachable={true}
        hueStreaming={false}
        hueReconnecting={true}
        modeLockReason={null}
        onModeChange={vi.fn()}
        onSwitchLight={vi.fn()}
      />,
    );

    expect(screen.getByText("lights:state.connecting")).toBeInTheDocument();
    expect(screen.getByTestId("output-row-hue")).toHaveAttribute("data-state", "silent");
    expect(screen.getByTestId("output-row-hue")).not.toHaveTextContent(/lit/i);
  });

  // The health reconciler drops "hue" from the active targets on Failed, so
  // the row fell through to "standby" beside the default green dot.
  it("says the Hue stream stopped when the backend reports it Failed", () => {
    render(
      <LightsPage
        mode={{ kind: "ambilight" }}
        switchedOn={["hue"]}
        localOutputConnected={false}
        localSink={null}
        hueConfigured={true}
        hueReachable={true}
        hueStreaming={false}
        hueStreamFailed={true}
        modeLockReason={null}
        onModeChange={vi.fn()}
        onSwitchLight={vi.fn()}
      />,
    );

    expect(screen.getByText("lights:state.streamStopped")).toBeInTheDocument();
    expect(screen.getByTestId("output-row-hue")).toHaveAttribute("data-state", "blocked");
    expect(screen.getByTestId("output-row-hue")).not.toHaveTextContent(/ready/i);
  });

  it("names the page for a screen reader", () => {
    type Props = ComponentProps<typeof LightsPage>;
    const page = (mode: LightingModeConfig) => (
      <LightsPage
        mode={mode}
        switchedOn={["usb"]}
        localOutputConnected={true}
        localSink={{ transport: "serial", id: "/dev/cu.usbserial-1420" }}
        hueConfigured={false}
        hueStreaming={false}
        modeLockReason={null}
        onModeChange={vi.fn<Props["onModeChange"]>()}
        onSwitchLight={vi.fn<Props["onSwitchLight"]>()}
      />
    );
    render(page({ kind: "off" }));
    expect(screen.getByRole("heading", { level: 1, name: "settings:nav.sections.lights" })).toBeInTheDocument();
  });

  // Rust keeps each mode's last settings; a payload from the page would be taken as a new choice.
  it("sends the kind alone when Ambilight is selected", async () => {
    const user = userEvent.setup();
    const onModeChange = vi.fn();

    render(
      <LightsPage
        mode={{ kind: "off" }}
        switchedOn={["usb"]}
        localOutputConnected={true}
        localSink={{ transport: "serial", id: "/dev/cu.usbserial-1420" }}
        hueConfigured={false}
        hueStreaming={false}
        modeLockReason={null}
        onModeChange={onModeChange}
        onSwitchLight={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("radio", { name: /Ambilight/ }));

    expect(onModeChange).toHaveBeenCalledWith({ kind: "ambilight" } satisfies LightingModeConfig);
  });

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
          modeLockReason={null}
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
        solid: { r: 0, g: 255, b: 0, brightness: 0.35 },
      } satisfies LightingModeConfig);
    });
  });

  // The reason and its "Open setup" live in the shell notice queue; the page
  // only disables what the lock covers.
  // The queue gives this page no line for it: without the button nothing here said why the modes are dim.
  it("offers the layout on the stage while a strip without one holds the modes back", () => {
    const onOpenLight = vi.fn<NonNullable<LightsPageProps["onOpenLight"]>>();
    render(
      <LightsPage
        mode={{ kind: "off" }}
        switchedOn={["usb"]}
        localOutputConnected={true}
        localSink={{ transport: "serial", id: "COM-TEST" }}
        hueConfigured={false}
        hueStreaming={false}
        modeLockReason={MODE_GUARD_REASONS.CALIBRATION_REQUIRED}
        onModeChange={vi.fn<LightsPageProps["onModeChange"]>()}
        onSwitchLight={vi.fn<LightsPageProps["onSwitchLight"]>()}
        onOpenLight={onOpenLight}
      />,
    );
    expect(screen.queryByTestId("stage-turn-on")).toBeNull();
    fireEvent.click(screen.getByTestId("stage-set-up-leds"));
    expect(onOpenLight).toHaveBeenCalledWith(expect.objectContaining({ id: "strip-1", reason: "setZoneCount" }));
  });

  it("keeps controls disabled when lock reason is CALIBRATION_REQUIRED, and leaves the explanation to the notice queue", () => {
    const onModeChange = vi.fn();

    render(
      <LightsPage
        mode={{ kind: "off" }}
        switchedOn={["usb"]}
        localOutputConnected={true}
        localSink={{ transport: "serial", id: "/dev/cu.usbserial-1420" }}
        hueConfigured={false}
        hueStreaming={false}
        modeLockReason={MODE_GUARD_REASONS.CALIBRATION_REQUIRED}
        onModeChange={onModeChange}
        onSwitchLight={vi.fn()}
      />,
    );

    expect(screen.getByRole("radio", { name: /Ambilight/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /Solid/ })).toBeDisabled();

    expect(screen.queryByText("shell:notices.messages.calibrationRequired")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "shell:notices.actions.ledSetup" })).not.toBeInTheDocument();
    expect(onModeChange).not.toHaveBeenCalled();
  });

  // Hue-only Ambilight running, a strip plugged in: the auto-added USB target
  // raised the lock, and Off and the output rows went with it while the lights ran.
  it("never locks Off or the output rows behind the calibration", async () => {
    const user = userEvent.setup();
    const onModeChange = vi.fn<ComponentProps<typeof LightsPage>["onModeChange"]>();
    const onSwitchLight = vi.fn<ComponentProps<typeof LightsPage>["onSwitchLight"]>();

    render(
      <LightsPage
        mode={{ kind: "ambilight" }}
        switchedOn={["usb", "hue"]}
        localOutputConnected={true}
        localSink={{ transport: "serial", id: "/dev/cu.usbserial-1420" }}
        hueConfigured={true}
        hueReachable={true}
        hueStreaming={true}
        modeLockReason={MODE_GUARD_REASONS.CALIBRATION_REQUIRED}
        onModeChange={onModeChange}
        onSwitchLight={onSwitchLight}
      />,
    );

    // Running: the power button turns the lights off, whatever else is locked.
    const off = screen.getByTestId("mode-button-off");
    expect(off).toBeEnabled();
    await user.click(off);
    expect(onModeChange).toHaveBeenCalledWith(expect.objectContaining({ kind: "off" }));

    const usbRow = screen.getByRole("switch", { name: "Strip" });
    expect(usbRow).toBeEnabled();
    await user.click(usbRow);
    expect(onSwitchLight).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "usb" }), false);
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
        modeLockReason={null}
        onModeChange={vi.fn()}
        onSwitchLight={onSwitchLight}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "HUE" }));

    expect(onSwitchLight).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "hue" }), true);
  });
});

// Guard parity with CompactLayout: a mode that needs somewhere to send frames
// must stay unreachable while nothing is connected, and the user must be told
// why. Off is exempt — parking the outputs is always safe.
describe("LightsPage — the local output row names what is actually bound", () => {
  function renderWithSink(localSink: LocalSink | null) {
    const view = render(
      <LightsPage
        mode={{ kind: "off" }}
        switchedOn={["usb"]}
        localOutputConnected={localSink !== null}
        localSink={localSink}
        hueConfigured={false}
        hueStreaming={false}
        modeLockReason={null}
        onModeChange={vi.fn()}
        onSwitchLight={vi.fn()}
      />,
    );
    // Asserted against the row itself rather than the document: a loose text query passed on a
    // word elsewhere while the row was wrong, which is how this defect stayed invisible.
    const row = view.container.querySelector('[data-testid="output-row-strip-1"]');
    return { view, row, text: (row?.textContent ?? "").replace(/\s+/g, " ").trim() };
  }

  /**
   * The defect: the row was gated on a serial port and hardcoded to say USB,
   * so a WLED-only setup saw "Not connected" on a disabled control while
   * Rust was perfectly able to drive the panel through `UsbOutputPlan::Wled`.
   */
  it("offers a WLED panel as a usable output rather than calling it a missing strip", () => {
    const { row, text } = renderWithSink({ transport: "wled", id: "192.168.1.42" });

    expect(text).toContain("WLED");
    expect(text).toContain("192.168.1.42");
    expect(text).not.toContain("CH340");
    expect(text).not.toContain("Not connected");
    expect(row).toHaveAttribute("data-state", "ready");
  });

  it("says a bound WLED panel is not answering", () => {
    const { row, text } = renderWithSink({ transport: "wled", id: "192.168.1.42", reachable: false });

    expect(text).toContain("lights:state.unreachable");
    expect(row).toHaveAttribute("data-state", "silent");
    expect(renderWithSink({ transport: "wled", id: "192.168.1.42" }).text).not.toContain("unreachable");
  });

  it("still names the chip when the bound sink is a serial strip", () => {
    const { text } = renderWithSink({
      transport: "serial",
      id: "/dev/cu.usbserial-1420",
    });

    expect(text).toContain("Strip");
    expect(text).toContain("CH340");
    expect(text).not.toContain("WLED");
  });

  // The fallback names one chip; a CP2102 strip labelled CH340 is wrong.
  it("names the product the OS reported instead of the fallback chip", () => {
    const { text } = renderWithSink({
      transport: "serial",
      id: "/dev/cu.SLAB_USBtoUART",
      product: "CP2102 USB to UART Bridge Controller",
    });

    expect(text).toContain("CP2102 USB to UART Bridge Controller");
    expect(text).not.toContain("CH340");
  });

  it("reports nothing connected when neither transport is bound", () => {
    const { row, text } = renderWithSink(null);

    expect(text).toContain("Not connected");
    expect(row).toHaveAttribute("data-state", "unplugged");
  });

  // The toggle read ON beside "Not connected", and a Hue nobody added had a row of its own. The
  // saved selection still holds both; only what is shown follows what there is.
  it("never shows an unavailable output as on while it stays selected", async () => {
    const onSwitchLight = vi.fn<LightsPageProps["onSwitchLight"]>();
    const view = render(
      <LightsPage
        mode={{ kind: "off" }}
        switchedOn={["usb", "hue"]}
        localOutputConnected={false}
        localSink={null}
        hueConfigured={false}
        hueStreaming={false}
        modeLockReason={null}
        onModeChange={vi.fn<(next: LightingModeConfig) => void>()}
        onSwitchLight={onSwitchLight}
      />,
    );
    await act(async () => {});
    const rows = view.container.querySelectorAll('[data-testid^="output-row-"]');
    expect([...rows].map((row) => row.getAttribute("data-state"))).toEqual(["unplugged"]);
    // The strip's page is its way on.
    expect(within(rows[0] as HTMLElement).queryAllByRole("switch")).toEqual([]);
    expect(onSwitchLight).not.toHaveBeenCalled();
  });

  // The row said the trouble and could not be pressed; the way to it was somewhere else on the page.
  it("opens the page of a light in trouble from its row, in place of a switch that cannot work", async () => {
    const onOpenLight = vi.fn<NonNullable<LightsPageProps["onOpenLight"]>>();
    render(
      <LightsPage
        mode={{ kind: "ambilight" }}
        switchedOn={["usb", "hue"]}
        localOutputConnected
        localSink={{ transport: "serial", id: "/dev/cu.usbserial-1420" }}
        hueConfigured
        hueReachable={false}
        hueProbeVerdict="unreachable"
        hueStreaming={false}
        modeLockReason={null}
        onModeChange={vi.fn<(next: LightingModeConfig) => void>()}
        onSwitchLight={vi.fn<LightsPageProps["onSwitchLight"]>()}
        onOpenLight={onOpenLight}
      />,
    );
    await act(async () => {});
    expect(screen.queryByRole("switch", { name: "HUE" })).toBeNull();
    expect(screen.getByRole("switch", { name: "Strip" })).toBeEnabled();

    await userEvent.setup().click(screen.getByRole("button", { name: /HUE.*lights:state\.unreachable/ }));
    expect(onOpenLight).toHaveBeenCalledWith(expect.objectContaining({ page: "hue", state: "silent" }));
  });

  // It was held on, and "off" was no choice of the user's to make here.
  it("lets go of the last light that can light, and then says that none is on", async () => {
    const onSwitchLight = vi.fn<LightsPageProps["onSwitchLight"]>();
    const show = (switchedOn: readonly HueRuntimeTarget[]) => (
      <LightsPage
        mode={{ kind: "off" }}
        switchedOn={switchedOn}
        localOutputConnected={switchedOn.length > 0}
        localSink={{ transport: "serial", id: "/dev/cu.usbserial-1420" }}
        hueConfigured
        hueReachable
        hueStreaming={false}
        modeLockReason={null}
        onModeChange={vi.fn<(next: LightingModeConfig) => void>()}
        onSwitchLight={onSwitchLight}
      />
    );
    const view = render(show(["usb"]));
    await act(async () => {});
    expect(screen.getByTestId("off-stage")).toHaveTextContent("lights:stage.dormant");
    expect(screen.getByTestId("stage-turn-on")).toBeEnabled();
    await userEvent.setup().click(screen.getByRole("switch", { name: "Strip" }));
    expect(onSwitchLight).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "usb" }), false);

    // The bridge answers, and lights nothing while it is off.
    view.rerender(show([]));
    expect(screen.getByTestId("off-stage")).toHaveTextContent("lights:stage.noneOn");
    // A button that could not be pressed stood under it.
    expect(screen.queryByTestId("stage-turn-on")).toBeNull();
    expect(screen.getByTestId("mode-button-ambilight")).toBeDisabled();
    for (const each of screen.getAllByRole("switch", { name: /Strip|HUE/ })) expect(each).toBeEnabled();
  });

  it("goes on saying that the lights are off while the only strip opens again", async () => {
    const [opening] = lightsOf([stripRow("connecting")]);
    render(
      <Page
        mode={{ kind: "off" }}
        lights={[opening!]}
        localOutputConnected={false}
        hueConfigured={false}
        modeLockReason={null}
        onModeChange={vi.fn<(next: LightingModeConfig) => void>()}
        onSwitchLight={vi.fn<LightsPageProps["onSwitchLight"]>()}
        onAddOutput={vi.fn<() => void>()}
      />,
    );
    await act(async () => {});
    expect(screen.getByTestId("off-stage")).toHaveTextContent("lights:stage.dormant");
    expect(screen.queryByTestId("stage-add-light")).toBeNull();
    expect(screen.getByTestId("stage-turn-on")).toBeDisabled();
  });

  it("leads to the Hue page while its setup is not finished", async () => {
    const onOpenLight = vi.fn<(light: Light) => void>();
    const [bridge] = lightsOf([hueRow("off")], [], null, false);
    render(
      <Page
        mode={{ kind: "off" }}
        lights={[bridge!]}
        localOutputConnected={false}
        hueConfigured={false}
        modeLockReason={null}
        onModeChange={vi.fn<(next: LightingModeConfig) => void>()}
        onSwitchLight={vi.fn<LightsPageProps["onSwitchLight"]>()}
        onAddOutput={vi.fn<() => void>()}
        onOpenLight={onOpenLight}
      />,
    );
    await act(async () => {});
    expect(screen.getByTestId("off-stage")).toHaveTextContent("lights:stage.trouble");
    await userEvent.setup().click(screen.getByTestId("stage-open-light"));
    expect(onOpenLight).toHaveBeenCalledWith(expect.objectContaining({ page: "hue" }));
  });

  // Adalight frames carry no brightness byte, so Rust scales the pixels: the slider works there too.
  it.each(["ambilight", "solid"] as const)("leaves %s's brightness free on an Adalight strip", async (kind) => {
    shellStateRef.current = {
      ledStrips: [
        {
          id: "strip-1",
          enabled: true,
          transport: { kind: "serial", portName: "COM3" },
          hardware: { firmwareProfile: "adalight" },
        },
      ],
    };
    try {
      await act(async () => {
        render(
          <LightsPage
            mode={{ kind }}
            switchedOn={["usb"]}
            localOutputConnected
            localSink={{ transport: "serial", id: "COM3" }}
            hueConfigured={false}
            hueStreaming={false}
            modeLockReason={null}
            onModeChange={() => {}}
            onSwitchLight={() => {}}
          />,
        );
      });
      expect(screen.getByTestId(`${kind}-brightness`)).toBeEnabled();
    } finally {
      shellStateRef.current = {};
    }
  });

  it("no longer carries the firmware profile, which moved to Devices → USB", async () => {
    const { view } = renderWithSink(null);
    await act(async () => {});
    expect(view.container.querySelector("[data-profile]")).toBeNull();
    expect(screen.queryByText("lights:led.firmwareProfile.lumasyncV1Label")).toBeNull();
  });
});

describe("LightsPage — output availability gate", () => {
  async function renderWithOutputs(
    props: Partial<{
      switchedOn: readonly HueRuntimeTarget[];
      localOutputConnected: boolean;
      hueConfigured: boolean;
      hueReachable: boolean;
      hueProbeVerdict: HueProbeVerdict | null;
      onModeChange: (next: LightingModeConfig) => void;
      onAddOutput: () => void;
    }> = {},
  ) {
    // LightsPage hydrates from shellStore on mount; those
    // promises settle after a synchronous test body returns, which is exactly
    // the update React warns about. Flush them here so every caller observes
    // the hydrated component instead of the first paint.
    let result!: ReturnType<typeof render>;
    await act(async () => {
      result = render(
        <LightsPage
        mode={{ kind: "off" }}
        switchedOn={props.switchedOn ?? ["usb", "hue"]}
        localOutputConnected={props.localOutputConnected ?? false}
        localSink={(props.localOutputConnected ?? false) ? { transport: "serial" as const, id: "/dev/cu.usbserial-1420" } : null}
        hueConfigured={props.hueConfigured ?? false}
        hueReachable={props.hueReachable ?? false}
        hueProbeVerdict={props.hueProbeVerdict ?? null}
        hueStreaming={false}
        modeLockReason={null}
        onModeChange={props.onModeChange ?? vi.fn()}
        onSwitchLight={vi.fn()}
        onAddOutput={props.onAddOutput}
        />,
      );
    });
    return result;
  }

  beforeEach(() => {
    shellStateRef.current = {};
  });

  // What is missing, and the way to fix it, is said by the shell notice queue
  // (buildShellNotices); a second copy here said it twice in full mode.
  it("keeps the last lit stage while off, out of reach, and turns that mode back on by kind", async () => {
    const onModeChange = vi.fn<(next: LightingModeConfig) => void>();
    await renderWithOutputs({ onModeChange, localOutputConnected: true });

    const dormant = screen.getByTestId("off-stage");
    expect(dormant.querySelector("[inert]")).not.toBeNull();
    expect(screen.getByTestId("ambilight-stage")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("stage-turn-on"));
    // Kind alone: Rust brings back the settings the dimmed stage shows.
    expect(onModeChange).toHaveBeenCalledWith({ kind: "ambilight" });
  });

  it("keeps the way on in place but disabled while nothing can light", async () => {
    await renderWithOutputs();
    expect(screen.getByTestId("off-stage")).toBeInTheDocument();
    expect(screen.getByTestId("stage-turn-on")).toBeDisabled();
    expect(screen.getByTestId("stage-turn-on")).toHaveAccessibleName("lights:power.turnOn");
  });

  // A fresh install opened on an amber "Turn on Ambilight" that did nothing.
  it("offers to add a light instead when nothing is connected", async () => {
    const onAddOutput = vi.fn<() => void>();
    await renderWithOutputs({ onAddOutput });
    expect(screen.queryByTestId("stage-turn-on")).toBeNull();
    expect(screen.getByText("lights:stage.noLights")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("stage-add-light"));
    expect(onAddOutput).toHaveBeenCalledTimes(1);
  });

  it("hands focus to the power switch when the way on is pressed", async () => {
    await renderWithOutputs({ onModeChange: vi.fn<(next: LightingModeConfig) => void>(), localOutputConnected: true });
    await userEvent.click(screen.getByTestId("stage-turn-on"));
    expect(screen.getByTestId("mode-button-off")).toHaveFocus();
  });

  it("disables the non-Off modes when nothing is connected, without an inline banner", async () => {
    const onModeChange = vi.fn();
    await renderWithOutputs({ onModeChange });

    expect(screen.getByRole("radio", { name: /Ambilight/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /Solid/ })).toBeDisabled();
    // Already off, the power button would turn the last mode on — which has nowhere to go either.
    expect(screen.getByTestId("mode-button-off")).toBeDisabled();

    expect(screen.queryByText("shell:notices.messages.outputNone")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "shell:notices.actions.devices" })).not.toBeInTheDocument();
    expect(onModeChange).not.toHaveBeenCalled();
  });

  it("blocks the scenes too — a scene starts a mode", async () => {
    await renderWithOutputs();

    for (const label of ["Movie", "Game", "Warm evening", "Reading", "Fireplace", "Aurora"]) {
      expect(screen.getByRole("radio", { name: label })).toBeDisabled();
    }
  });

  it("treats a configured-but-unreachable bridge as no output", async () => {
    await renderWithOutputs({
      hueConfigured: true,
      hueReachable: false,
      hueProbeVerdict: "unreachable",
    });

    expect(screen.getByRole("radio", { name: /Ambilight/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /Solid/ })).toBeDisabled();
  });

  // Rust has nothing against the light yet; the checking notice is the queue's (buildShellNotices).
  it("says nothing against the Hue row while the bridge's first probe runs, and keeps the modes shut", async () => {
    await renderWithOutputs({ hueConfigured: true, hueReachable: false, hueProbeVerdict: null });

    expect(screen.getByTestId("output-row-hue")).toHaveAttribute("data-state", "ready");
    expect(screen.queryByTestId("output-checking")).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Ambilight/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /Solid/ })).toBeDisabled();
    expect(screen.getByTestId("mode-button-off")).toBeDisabled();
  });

  it("enables the non-Off modes once a reachable bridge is the only output", async () => {
    await renderWithOutputs({ hueConfigured: true, hueReachable: true });

    expect(screen.getByRole("radio", { name: /Ambilight/ })).toBeEnabled();
    expect(screen.getByRole("radio", { name: /Solid/ })).toBeEnabled();
  });

  // The mode was offered and refused: the strip that is on is out, and Hue is off.
  it("keeps them locked while the bridge that answers has its light off", async () => {
    await renderWithOutputs({ switchedOn: ["usb"], hueConfigured: true, hueReachable: true });
    expect(screen.getByRole("radio", { name: /Ambilight/ })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "HUE" })).toBeEnabled();
  });
});

// The "+" wrote an empty Hue zone at the room's origin behind a load → save.
// Outputs are added on Devices, so that is all it does now.
describe("LightsPage — add output", () => {
  beforeEach(() => {
    saveMock.mockClear();
    shellStateRef.current = { lastHueAreaId: "area-1", roomMap: { ...DEFAULT_ROOM_MAP } };
  });

  it("opens Devices and writes nothing to the room map", async () => {
    const user = userEvent.setup();
    const onAddOutput = vi.fn<() => void>();
    render(
      <LightsPage
        mode={{ kind: "off" }}
        switchedOn={["hue"]}
        localOutputConnected={false}
        localSink={null}
        hueConfigured={true}
        hueReachable={true}
        hueStreaming={false}
        modeLockReason={null}
        onModeChange={vi.fn()}
        onSwitchLight={vi.fn()}
        onAddOutput={onAddOutput}
      />,
    );

    await user.click(await screen.findByRole("button", { name: "lights:stage.addLight" }));

    expect(onAddOutput).toHaveBeenCalledOnce();
    expect(saveMock).not.toHaveBeenCalled();
  });
});

describe("LightsPage — serial link budget note", () => {
  function renderAmbilight() {
    return render(
      <LightsPage
        mode={{ kind: "ambilight", ambilight: { brightness: 1 } }}
        switchedOn={["usb"]}
        localOutputConnected={true}
        localSink={{ transport: "serial", id: "/dev/cu.usbserial-1420" }}
        hueConfigured={false}
        hueStreaming={false}
        modeLockReason={null}
        onModeChange={vi.fn()}
        onSwitchLight={vi.fn()}
      />,
    );
  }

  async function settle() {
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
  }

  beforeEach(() => {
    telemetryMock.mockReset();
    telemetryMock.mockResolvedValue({ usb: {}, hue: null, health: NO_RUNTIME_HEALTH_ISSUES });
    shellStateRef.current = {};
  });

  it("explains the shortfall next to the FPS readout when the link is constrained", async () => {
    renderAmbilight();
    await settle();

    pushHealth({ linkConstrained: true, linkMaxFps: 19.01 });

    const note = screen.getByRole("status");
    expect(note).toHaveTextContent(
      "USB link limit — at 115,200 baud this strip carries about 19 fps.",
    );
    expect(note).toHaveTextContent("Shorten the strip or output over WLED.");
  });

  // The rate and the speed are one strip's, so the speed comes with the rate rather than from a strip
  // the page would have to guess.
  it.each([
    ["en", "at 500,000 baud"],
    ["tr", "at 500.000 baud"],
  ])("names the speed Rust sent with the rate, as %s writes it", async (lang, spoken) => {
    language.current = lang;
    try {
      renderAmbilight();
      await settle();
      pushHealth({ linkConstrained: true, linkMaxFps: 26, linkBaud: 500000 });
      expect(screen.getByRole("status")).toHaveTextContent(spoken);
    } finally {
      language.current = "en";
    }
  });

  it("stays silent on a session with no serial link, whatever the flag says", async () => {
    // The 0 sentinel is "no serial link", not "zero fps" — gating on
    // `linkMaxFps < 30` instead of the helper would show the note here.
    renderAmbilight();
    await settle();

    pushHealth({ linkConstrained: true, linkMaxFps: 0 });

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("stays silent on a healthy strip", async () => {
    renderAmbilight();
    await settle();

    pushHealth({ linkConstrained: false, linkMaxFps: 58.2 });

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("reads the pushed budget and never polls for it", async () => {
    vi.useFakeTimers();
    try {
      renderAmbilight();
      await settle();
      pushHealth({ linkConstrained: true, linkMaxFps: 19.01 });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });

      expect(screen.getByRole("status")).toBeInTheDocument();
      // The one read seeds the store at first mount; nothing ticks after it.
      expect(telemetryMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("LightsPage — Ambilight mode settings card", () => {
  function usbSnapshot() {
    return {
      usb: {
        captureFps: 60,
        sendFps: 58,
        queueHealth: "healthy" as const,
        frameLatencyMs: 12,
        linkConstrained: false,
        linkMaxFps: 60,
      },
      health: NO_RUNTIME_HEALTH_ISSUES,
      hue: null,
    };
  }

  function renderAmbilight(targets: ("usb" | "hue")[]) {
    return render(
      <LightsPage
        mode={{ kind: "ambilight", ambilight: { brightness: 1 } }}
        switchedOn={targets}
        localOutputConnected={targets.includes("usb")}
        localSink={targets.includes("usb") ? { transport: "serial" as const, id: "/dev/cu.usbserial-1420" } : null}
        hueConfigured={targets.includes("hue")}
        hueReachable={targets.includes("hue")}
        hueStreaming={targets.includes("hue")}
        modeLockReason={null}
        onModeChange={vi.fn()}
        onSwitchLight={vi.fn()}
      />,
    );
  }

  beforeEach(() => {
    telemetryMock.mockReset();
    shellStateRef.current = {};
  });

  // One brightness for every mode, said three times above its own slider.
  it("says what each mode does, and its brightness only at the slider", async () => {
    telemetryMock.mockResolvedValue(usbSnapshot());
    renderAmbilight(["usb"]);
    await screen.findByTestId("ambilight-stage");
    expect(screen.getByTestId("mode-button-ambilight")).toHaveTextContent("Follows the screen");
    for (const tile of screen.getAllByRole("radio", { name: /Ambilight|Solid|Effect/ })) {
      expect(tile).not.toHaveTextContent(/%|brightness/);
    }
  });

  it("keeps the tuning controls and shows no live capture readout", async () => {
    telemetryMock.mockResolvedValue(usbSnapshot());
    renderAmbilight(["usb"]);

    expect(await screen.findByTestId("ambilight-stage")).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "lights:signal.profile.brightness" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "lights:signal.profile.saturation" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "lights:signal.profile.blackBorder" })).toBeInTheDocument();
    expect(
      await screen.findByRole("radiogroup", { name: "lights:signal.smoothing.title" }),
    ).toBeInTheDocument();

    expect(screen.queryByText(/\bfps\b|pkt\/s|\d+ms\b/)).not.toBeInTheDocument();
  });

  it("shows no link note when no local output is a target, whatever was pushed", async () => {
    telemetryMock.mockResolvedValue(usbSnapshot());
    await act(async () => {
      renderAmbilight(["hue"]);
    });

    pushHealth({ linkConstrained: true, linkMaxFps: 19.01 });

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});

// Room-aware turns on by itself when the room map has a TV (a template adds
// one), so the dock says so — only while Hue is an output, since nothing else
// is sampled by room position.
describe("LightsPage — room-aware indicator", () => {
  const tvAnchor = { x: 1.5, y: 0, width: 1.2, height: 0.1 };
  const chipName = "roomMap:roomAware.ariaLabel";

  beforeEach(() => {
    shellStateRef.current = {};
  });

  const pausedChipName = "roomMap:roomAware.pausedAriaLabel";

  function renderWith(
    switchedOn: Array<"usb" | "hue">,
    hue: {
      configured?: boolean;
      reachable?: boolean;
      verdict?: "reachable" | "credentialRejected" | "unreachable" | null;
    } = {},
  ) {
    render(
      <LightsPage
        mode={{ kind: "ambilight" }}
        switchedOn={switchedOn}
        localOutputConnected={true}
        localSink={{ transport: "serial", id: "/dev/cu.usbserial-1420" }}
        hueConfigured={hue.configured ?? true}
        hueReachable={hue.reachable ?? true}
        hueProbeVerdict={hue.verdict ?? "reachable"}
        hueStreaming={false}
        modeLockReason={null}
        onModeChange={vi.fn()}
        onSwitchLight={vi.fn()}
      />,
    );
  }

  it("shows when the room map has a TV and Hue is on", async () => {
    shellStateRef.current = { roomMap: { ...DEFAULT_ROOM_MAP, tvAnchor } };
    renderWith(["usb", "hue"]);
    expect(await screen.findByRole("button", { name: chipName })).toBeInTheDocument();
  });

  it("stays hidden without a TV anchor", async () => {
    shellStateRef.current = { roomMap: { ...DEFAULT_ROOM_MAP } };
    renderWith(["usb", "hue"]);
    await act(async () => {});
    expect(screen.queryByRole("button", { name: chipName })).not.toBeInTheDocument();
  });

  it("stays hidden when Hue is off", async () => {
    shellStateRef.current = { roomMap: { ...DEFAULT_ROOM_MAP, tvAnchor } };
    renderWith(["usb"]);
    await act(async () => {});
    expect(screen.queryByRole("button", { name: chipName })).not.toBeInTheDocument();
  });

  // The audit caught the chip claiming room-aware sampling under a Hue row
  // that said re-pair was required and nothing was streaming.
  it.each([
    ["the key is rejected", "credentialRejected", "roomMap:roomAware.paused.keyRejected"],
    ["the bridge is unreachable", "unreachable", "roomMap:roomAware.paused.unreachable"],
  ] as const)("reads paused, not on, when %s", async (_label, verdict, reasonKey) => {
    shellStateRef.current = { roomMap: { ...DEFAULT_ROOM_MAP, tvAnchor } };
    renderWith(["usb", "hue"], { reachable: false, verdict });
    const chip = await screen.findByRole("button", { name: pausedChipName });
    expect(chip).toHaveTextContent("roomMap:roomAware.pausedLabel");
    expect(screen.queryByRole("button", { name: chipName })).not.toBeInTheDocument();
    fireEvent.click(chip);
    expect(screen.getByText(reasonKey)).toBeVisible();
  });

  it("stays hidden when no bridge is paired", async () => {
    shellStateRef.current = { roomMap: { ...DEFAULT_ROOM_MAP, tvAnchor } };
    renderWith(["usb", "hue"], { configured: false, reachable: false, verdict: null });
    await act(async () => {});
    expect(screen.queryByRole("button", { name: chipName })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: pausedChipName })).not.toBeInTheDocument();
  });
});
