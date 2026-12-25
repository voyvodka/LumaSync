import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FIRMWARE_PROFILE,
  SERIAL_CONNECT_STATUS,
  SERIAL_DISCONNECT_STATUS,
  type HealthCheckView,
  type LocalOutputsSnapshot,
} from "@/shared/contracts/device";
import type { ShellState } from "@/shared/contracts/shell";
import type { StripHardware } from "@/shared/contracts/strips";
import type * as lightsApi from "@/features/lights/lightsApi";
import type { LightRow, UpdateLightStatusCode } from "@/shared/contracts/lights";
import { lightsNow, stripRow, type LightWay } from "@/test/lights";

import {
  LightingControlProvider,
  type LightingControlActions,
  type LightingControlState,
} from "@/features/mode/state/lightingControl";
import type { UseDeviceConnectionResult } from "../../useDeviceConnection";
import type { FlashOutcome } from "../../state/stripFlash";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const world = vi.hoisted(() => ({
  snapshot: { revision: 1, outputs: [], driven: null, wledRestore: null } as LocalOutputsSnapshot,
  flash: "lit" as FlashOutcome,
  stored: {} as Partial<ShellState>,
}));

vi.mock("../../state/localOutputsStore", () => ({
  useLocalOutputs: <S,>(selector: (state: { snapshot: LocalOutputsSnapshot }) => S) =>
    selector({ snapshot: world.snapshot }),
}));

vi.mock("../../state/stripFlash", async (importActual) => {
  const actual = await importActual<typeof import("../../state/stripFlash")>();
  return { ...actual, flashStrip: vi.fn(async () => world.flash) };
});

const disconnectSerialPort = vi.hoisted(() => vi.fn<typeof import("../../deviceConnectionApi").disconnectSerialPort>());
vi.mock("../../deviceConnectionApi", () => ({ disconnectSerialPort }));

const ensure = vi.hoisted(() => vi.fn<(port: string, previous: string | null) => Promise<unknown[]>>(async () => []));
vi.mock("../../model/usbStripRoster", () => ({ ensureStripForPort: ensure }));

vi.mock("../../useAdvertisedFirmware", () => ({
  useAdvertisedFirmware: () => ({ profile: undefined, pixelLayout: undefined }),
}));

const { updateLight, retryLight, forgetLight } = vi.hoisted(() => ({
  updateLight: vi.fn<typeof lightsApi.updateLight>(),
  retryLight: vi.fn<typeof lightsApi.retryLight>(),
  forgetLight: vi.fn<typeof lightsApi.forgetLight>(),
}));
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}), updateLight, retryLight, forgetLight }));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: async () => world.stored,
    onSaved: () => () => {},
  },
}));

import { checkSetupOf } from "@/features/strips/model/stripSelectors";
import { markFirmwareAssumed } from "../../state/assumedFirmware";
import type { PortHealthCheck } from "../../state/connectionTypes";
import { markStripLit } from "../../state/stripFlash";
import { StripPage } from "../StripPage";

const PORT = "/dev/cu.usbserial-1420";

type Nav = () => Promise<void>;

const strip = (way: LightWay = "ready", patch: Partial<LightRow> = {}): LightRow => stripRow(way, { address: PORT, ...patch });
/** The row of a strip whose hardware is `hardware`, as Rust splits it. */
const built = ({ firmwareProfile, ...hardware }: StripHardware): LightRow =>
  strip("ready", { hardware, brand: firmwareProfile === FIRMWARE_PROFILE.ADALIGHT ? "adalight" : "lumasync" });
const answer = <T extends string>(code: T, ...lights: LightRow[]) => ({
  status: { code, message: "", details: null },
  snapshot: lightsNow(...lights),
});

/** Whether the port is open now; with an error, what the OS said when it would not open. */
function port(connected: boolean, osError: string | null = null) {
  world.snapshot = {
    revision: world.snapshot.revision + 1,
    outputs: [
      {
        kind: "serial",
        portName: PORT,
        connected,
        status: { code: osError === null ? SERIAL_CONNECT_STATUS.OK : SERIAL_CONNECT_STATUS.IO_ERROR, message: "", details: osError },
        firmware: null,
        updatedAtUnixMs: 0,
      },
    ],
    driven: connected ? { kind: "serial", portName: PORT } : null,
    wledRestore: null,
  };
}

function device(overrides: Partial<UseDeviceConnectionResult> = {}): UseDeviceConnectionResult {
  return {
    status: "idle",
    ports: [{ portName: PORT, product: "CH340 USB Serial", isSupported: true } as UseDeviceConnectionResult["ports"][number]],
    selectedPort: null,
    connectedPort: null,
    statusCard: null,
    isScanning: false,
    isConnecting: false,
    isHealthChecking: false,
    activeOperation: "idle" as UseDeviceConnectionResult["activeOperation"],
    healthCheckingPort: null,
    healthChecks: {},
    isConnected: false,
    selectPort: vi.fn<UseDeviceConnectionResult["selectPort"]>(),
    connectSelectedPort: vi.fn<UseDeviceConnectionResult["connectSelectedPort"]>(async () => true),
    runHealthCheck: vi.fn<Nav>(async () => {}),
    ...overrides,
  };
}

async function renderPage(
  props: {
    light?: LightRow;
    device?: UseDeviceConnectionResult;
    onNavigateToLedSetup?: () => void;
    autoFlash?: boolean;
    onAutoFlashDone?: () => void;
  } = {},
) {
  const view = render(
    <StripPage
      isActive
      light={props.light ?? strip()}
      port={PORT}
      name="USB strip"
      device={props.device ?? device()}
      onNavigateToLedSetup={props.onNavigateToLedSetup ?? (() => {})}
      onNavigateToRoomMap={() => {}}
      autoFlash={props.autoFlash}
      onAutoFlashDone={props.onAutoFlashDone}
    />,
  );
  // The page reads the store on mount; settling it here keeps that update inside act.
  await act(async () => {});
  return view;
}

const isPrimary = (element: HTMLElement) => /primary/.test(element.className);

beforeEach(() => {
  world.flash = "lit";
  world.stored = {};
  port(true);
  updateLight.mockReset().mockImplementation(async () => answer("LIGHT_UPDATED", strip()));
  retryLight.mockReset().mockImplementation(async () => answer("LIGHT_RETRYING", strip()));
  forgetLight.mockReset().mockImplementation(async () => answer("LIGHT_FORGOTTEN"));
  disconnectSerialPort.mockReset();
  markStripLit("strip-1", true);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("StripPage — the strip's state and its one action", () => {
  it("a strip let go of says so, offers Connect as the page's amber, and is no failure", async () => {
    port(false);
    await renderPage({ light: strip("off", { on: true, detail: "DISCONNECTED" }) });

    expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.notConnected");
    expect(screen.queryByTestId("strip-why")).toBeNull();
    const connect = screen.getByTestId("strip-connect");
    expect(connect).toHaveTextContent("device:strip.action.connect");
    expect(isPrimary(connect)).toBe(true);
    // One amber at rest: a strip with no layout waits behind the connect.
    expect(isPrimary(screen.getByTestId("strip-layout-open"))).toBe(false);

    await act(async () => void fireEvent.click(connect));
    expect(retryLight).toHaveBeenCalledExactlyOnceWith("strip-1");
  });

  it("a connected strip with no layout makes Set up the amber, and it opens LED Setup", async () => {
    const onNavigateToLedSetup = vi.fn<() => void>();
    await renderPage({ light: strip("noLeds"), onNavigateToLedSetup });

    expect(screen.getByTestId("strip-state")).toHaveTextContent("device:strip.state.connected");
    expect(screen.queryByTestId("strip-why")).toBeNull();
    expect(isPrimary(screen.getByTestId("strip-flash"))).toBe(false);
    const setUp = screen.getByTestId("strip-layout-open");
    expect(isPrimary(setUp)).toBe(true);
    expect(setUp).toHaveTextContent("device:strip.action.setUp");
    fireEvent.click(setUp);
    expect(onNavigateToLedSetup).toHaveBeenCalledTimes(1);
  });

  it("a strip with a layout reads its size and offers Edit", async () => {
    await renderPage({
      light: strip("ready", {
        layout: {
          counts: { top: 30, right: 20, bottom: 0, left: 20 },
          bottomMissing: 0,
          cornerOwnership: "horizontal",
          visualPreset: "subtle",
          startAnchor: "top-start",
          direction: "cw",
          totalLeds: 70,
        },
      }),
    });
    expect(screen.getByTestId("strip-layout")).toHaveTextContent("device:strip.layoutValue");
    expect(screen.getByTestId("strip-layout-open")).toHaveTextContent("device:strip.action.edit");
  });

  it("a port that went away waits for it, with nothing to press", async () => {
    port(false);
    await renderPage({ light: strip("notConnected", { detail: "PORT_NOT_FOUND" }) });
    expect(screen.getByTestId("strip-state")).toHaveTextContent("device:strip.state.reconnecting");
    expect(screen.queryByTestId("strip-connect")).toBeNull();
    expect(screen.queryByTestId("strip-flash")).toBeNull();
    // The word says it; a red "Port not found" under it grew the row and read as a fault.
    expect(screen.queryByTestId("strip-why")).toBeNull();
  });

  // The page read "Connected" beside a strip nothing reached.
  it("says of a strip whose sends fail, or that did not start, what Lights says, and why", async () => {
    const view = await renderPage({ light: strip("unreachable", { reason: null, detail: "LED_OUTPUT_WRITE_FAILED" }) });
    expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.unreachable");
    expect(screen.getByTestId("strip-why")).toHaveTextContent("lights:why.silent");
    view.unmount();
    await renderPage({ light: strip("stopped", { detail: "LED_OUTPUT_WRITE_FAILED" }) });
    expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.stopped");
    expect(screen.getByTestId("strip-why")).toHaveTextContent("lights:why.fault");
    await act(async () => void fireEvent.click(screen.getByTestId("strip-connect")));
    expect(retryLight).toHaveBeenCalledExactlyOnceWith("strip-1");
  });

  // At launch nobody pressed anything: the reason comes from what Rust recorded for the port.
  it("a port held elsewhere says why, with the OS's words and the code behind one ⓘ", async () => {
    port(false, "os error 16");
    await renderPage({ light: strip("openFailed", { detail: SERIAL_CONNECT_STATUS.IO_ERROR }) });
    expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.openFailed");
    expect(screen.getByTestId("strip-connect")).toHaveTextContent("device:strip.action.retry");
    const note = screen.getByTestId("strip-why");
    expect(note).toHaveTextContent("lights:why.portInUse");
    expect(note).not.toHaveTextContent("os error 16");
    fireEvent.click(within(note).getByRole("button", { name: "device:strip.codeTip" }));
    const tip = await screen.findByRole("dialog", { name: "device:strip.codeTip" });
    expect(tip).toHaveTextContent("os error 16");
    expect(within(tip).getByTestId("strip-fault-code")).toHaveTextContent(SERIAL_CONNECT_STATUS.IO_ERROR);
  });

  it("a retry that fails at once still reads Connecting for a moment, and the note stays put", async () => {
    port(false);
    const refused = strip("openFailed", { detail: SERIAL_CONNECT_STATUS.IO_ERROR });
    const view = await renderPage({ light: refused });
    const rerender = (light: LightRow) =>
      view.rerender(
        <StripPage isActive light={light} port={PORT} name="USB strip" device={device()} onNavigateToLedSetup={() => {}} onNavigateToRoomMap={() => {}} />,
      );

    await act(async () => void fireEvent.click(screen.getByTestId("strip-connect")));
    rerender(strip("connecting"));
    expect(screen.getByTestId("strip-why")).toBeInTheDocument();
    rerender(refused);
    expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.connecting");
    expect(screen.getByTestId("strip-why")).toBeInTheDocument();

    await waitFor(() => expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.openFailed"));
    expect(screen.getByTestId("strip-why")).toBeInTheDocument();
  });

  it("a strip the outputs leave out reads Off, and can still be blinked", async () => {
    await renderPage({ light: strip("off") });
    expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.off");
    expect(screen.getByTestId("strip-flash")).toBeInTheDocument();
    expect(screen.queryByTestId("strip-connect")).toBeNull();
  });
});

// Beside another strip that is on, its switch on Lights is held: this page is the way back.
describe("StripPage — a strip that is off", () => {
  const card = { variant: "error", code: SERIAL_CONNECT_STATUS.IO_ERROR, message: "held", details: "os error 5" } as const;

  it("is connected by the user's own connect, and not blinked", async () => {
    port(false);
    const state = device({ lastSuccessfulPort: "COM3" });
    await renderPage({ light: strip("off"), device: state });
    expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.off");
    expect(screen.queryByTestId("strip-flash")).toBeNull();
    const connect = screen.getByTestId("strip-connect");
    expect(connect).toHaveTextContent("device:strip.action.connect");

    await act(async () => void fireEvent.click(connect));
    expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.connecting");
    expect(state.selectPort).toHaveBeenCalledExactlyOnceWith(PORT);
    expect(state.connectSelectedPort).toHaveBeenCalledTimes(1);
    expect(ensure).toHaveBeenCalledWith(PORT, "COM3");
    // Which refuses a strip that is switched off.
    expect(retryLight).not.toHaveBeenCalled();
  });

  // In a file with every strip off the launch opens them all, and Blink turns none on.
  it("is connected the same way when it is off by itself and its port is open", async () => {
    const state = device({ lastSuccessfulPort: PORT });
    await renderPage({ light: strip("off", { enabled: false }), device: state });
    expect(screen.queryByTestId("strip-flash")).toBeNull();
    await act(async () => void fireEvent.click(screen.getByTestId("strip-connect")));
    expect(state.connectSelectedPort).toHaveBeenCalledTimes(1);
  });

  it("says why its port would not open, from the launch's try or the user's", async () => {
    port(false, "os error 5");
    const view = await renderPage({ light: strip("off") });
    expect(screen.getByTestId("strip-connect")).toHaveTextContent("device:strip.action.retry");
    expect(screen.getByTestId("strip-connect-error")).toBeInTheDocument();
    view.unmount();

    world.snapshot = { ...world.snapshot, outputs: [] };
    await renderPage({ light: strip("off"), device: device({ selectedPort: PORT, statusCard: card }) });
    expect(screen.getByTestId("strip-connect")).toHaveTextContent("device:strip.action.retry");
    expect(screen.getByTestId("strip-connect-error")).toBeInTheDocument();
  });

  it("asks for the cable where that is out", async () => {
    port(false);
    const [entry] = world.snapshot.outputs;
    world.snapshot = {
      ...world.snapshot,
      outputs: [{ ...entry!, status: { code: "PORT_NOT_FOUND", message: "", details: null } } as LocalOutputsSnapshot["outputs"][number]],
    };
    await renderPage({ light: strip("off") });
    expect(screen.getByTestId("strip-connect-error")).toBeInTheDocument();
    expect(screen.queryByTestId("strip-connect")).toBeNull();
    expect(screen.queryByTestId("strip-flash")).toBeNull();
  });
});

describe("StripPage — flash and ask", () => {
  it("No turns the strip into Didn't light with what to check; Yes clears it", async () => {
    await renderPage();

    fireEvent.click(screen.getByTestId("strip-flash"));
    await screen.findByTestId("strip-flash-question");
    fireEvent.click(screen.getByTestId("strip-flash-no"));

    expect(screen.getByTestId("strip-state")).toHaveTextContent("device:strip.state.unlit");
    expect(screen.getByTestId("strip-unlit-help")).toHaveTextContent("device:strip.flash.help.ground");
    // The page swap keeps the leaving face for its exit, hidden from assistive tech.
    const retry = screen.getByRole("button", { name: "device:strip.action.retry" });
    expect(retry).toHaveAttribute("data-testid", "strip-flash");
    expect(isPrimary(retry)).toBe(true);
    // The retry is the amber now; the layout waits.
    expect(isPrimary(screen.getByTestId("strip-layout-open"))).toBe(false);

    fireEvent.click(retry);
    await screen.findByTestId("strip-flash-question");
    fireEvent.click(screen.getByTestId("strip-flash-yes"));
    expect(screen.getByTestId("strip-state")).toHaveTextContent("device:strip.state.connected");
  });

  it("a flash that did not reach the strip says so instead of asking", async () => {
    world.flash = "notSent";
    await renderPage();

    fireEvent.click(screen.getByTestId("strip-flash"));
    expect(await screen.findByTestId("strip-flash-problem")).toHaveTextContent("device:strip.flash.notSent");
    expect(screen.queryByTestId("strip-flash-question")).toBeNull();
  });
});

describe("StripPage — the menu", () => {
  it("Disconnect lets go of this port; a refusal is told", async () => {
    disconnectSerialPort.mockResolvedValue({
      portName: PORT,
      status: { code: SERIAL_DISCONNECT_STATUS.FAILED, message: "held", details: null },
    });
    await renderPage();

    fireEvent.click(screen.getByTestId("strip-more"));
    fireEvent.click(await screen.findByRole("button", { name: "device:strip.action.disconnect" }));
    await waitFor(() => expect(disconnectSerialPort).toHaveBeenCalledWith(PORT));
    expect(await screen.findByText("device:strip.disconnectFailed")).toBeInTheDocument();
  });

  it("a strip not connected has nothing to disconnect", async () => {
    port(false);
    await renderPage();
    fireEvent.click(screen.getByTestId("strip-more"));
    expect(await screen.findByRole("button", { name: "device:strip.action.openInMap" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "device:strip.action.disconnect" })).toBeNull();
  });
});

describe("StripPage — name", () => {
  it("the pencil opens an empty field; Enter keeps what was typed on this strip", async () => {
    await renderPage();

    fireEvent.click(screen.getByTestId("strip-rename"));
    const input = screen.getByTestId("strip-name-input") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input.placeholder).toBe("USB strip");
    fireEvent.change(input, { target: { value: "  Desk  " } });
    fireEvent.keyDown(input, { key: "Enter" });

    // Rust trims it, and cuts a longer one.
    await waitFor(() => expect(updateLight).toHaveBeenCalledExactlyOnceWith("strip-1", { name: "  Desk  " }));
    expect(screen.queryByTestId("strip-name-input")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("USB strip");
  });

  it("Esc puts the name back and saves nothing", async () => {
    await renderPage();

    fireEvent.click(screen.getByTestId("strip-rename"));
    const input = screen.getByTestId("strip-name-input");
    fireEvent.change(input, { target: { value: "Desk" } });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.blur(input);

    expect(updateLight).not.toHaveBeenCalled();
    expect(screen.queryByTestId("strip-name-input")).toBeNull();
  });
});

describe("StripPage — hardware", () => {
  it("a chip change is saved on this strip by id", async () => {
    await renderPage({ light: strip("ready", { id: "strip-2" }) });

    fireEvent.click(screen.getByTestId("strip-chip-sk6812-rgbw"));
    await waitFor(() => expect(updateLight).toHaveBeenCalledExactlyOnceWith("strip-2", { hardware: { chipType: "sk6812-rgbw" } }));
  });

  it.each<UpdateLightStatusCode>(["LIGHT_NOT_SAVED", "LIGHT_INVALID"])("a change answered with %s is told, not swallowed", async (code) => {
    updateLight.mockImplementation(async () => answer(code, strip()));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await renderPage();

    fireEvent.click(screen.getByTestId("strip-chip-sk6812-rgbw"));
    expect(await screen.findByTestId("strip-hardware-failed")).toBeInTheDocument();
  });
});

describe("StripPage — a firmware the controller did not name", () => {
  const adalight = built({ firmwareProfile: "adalight" });
  const mark = (assumed: boolean) => act(() => markFirmwareAssumed(PORT, assumed));
  afterEach(() => mark(false));

  it("says in one line that the strip starts on Adalight, until the strip lights", async () => {
    mark(true);
    await renderPage({ light: adalight });
    expect(screen.getByTestId("strip-firmware-assumed")).toHaveTextContent("device:strip.firmware.assumed");

    fireEvent.click(screen.getByTestId("strip-flash"));
    await screen.findByTestId("strip-flash-question");
    fireEvent.click(screen.getByTestId("strip-flash-no"));
    expect(screen.getByTestId("strip-firmware-assumed")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "device:strip.action.retry" }));
    await screen.findByTestId("strip-flash-question");
    fireEvent.click(screen.getByTestId("strip-flash-yes"));
    await waitFor(() => expect(screen.queryByTestId("strip-firmware-assumed")).toBeNull());
  });

  it("lets the user change it, and drops the line once they do", async () => {
    mark(true);
    await renderPage({ light: adalight });

    fireEvent.click(screen.getByTestId("strip-firmware-lumasync-v1"));
    await waitFor(() => expect(updateLight).toHaveBeenCalledExactlyOnceWith("strip-1", { brand: "lumasync" }));
    await waitFor(() => expect(screen.queryByTestId("strip-firmware-assumed")).toBeNull());
  });

  it("says nothing about a strip the user set up", async () => {
    await renderPage({ light: adalight });
    expect(screen.queryByTestId("strip-firmware-assumed")).toBeNull();
  });
});

describe("StripPage — health", () => {
  const failed: HealthCheckView = {
    pass: false,
    checkedAtUnixMs: 0,
    steps: [
      { step: "PORT_VISIBLE", pass: true, code: "PORT_VISIBLE", message: "", details: null },
      { step: "CONNECT_AND_VERIFY", pass: false, code: "SERIAL_HEALTH_HANDSHAKE_TIMEOUT", message: "timeout", details: null },
    ],
  } as unknown as HealthCheckView;

  /** What the controller keeps of a check made with `hardware`. */
  const kept = (check: HealthCheckView, hardware: StripHardware = {}): PortHealthCheck => ({
    ...check,
    madeWith: checkSetupOf(hardware),
  });

  it("never run reads so, and Check runs it on this port", async () => {
    const dev = device();
    await renderPage({ device: dev });

    expect(screen.getByTestId("strip-health-value")).toHaveTextContent("device:strip.health.never");
    fireEvent.click(screen.getByTestId("strip-health-run"));
    expect(dev.selectPort).toHaveBeenCalledWith(PORT);
    expect(dev.runHealthCheck).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["at its own speed when one is saved for its firmware", { firmwareProfile: "adalight", serialBaud: 500_000 }, 500_000],
    ["with a handshake when the saved speed is not in use", { serialBaud: 500_000 }, undefined],
  ] as const)("checks a strip %s", async (_name, hardware, baudRate) => {
    const dev = device();
    await renderPage({ device: dev, light: built(hardware) });
    fireEvent.click(screen.getByTestId("strip-health-run"));
    expect(dev.runHealthCheck).toHaveBeenCalledExactlyOnceWith(checkSetupOf(hardware), baudRate);
  });

  it("a failed check names the failing step and says what to do", async () => {
    await renderPage({ device: device({ healthChecks: { [PORT]: kept(failed) } }) });
    fireEvent.click(screen.getByTestId("strip-health-run"));

    expect(screen.getByTestId("strip-health-value")).toHaveTextContent(
      "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_HANDSHAKE_TIMEOUT.label",
    );
    expect(within(screen.getByTestId("strip-health-failed")).getByText(
      "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_HANDSHAKE_TIMEOUT.hint",
    )).toBeInTheDocument();
  });

  // Adalight never answers, so its silence is no fault, and "pick Adalight" is no advice for it.
  it.each(["SERIAL_HEALTH_HANDSHAKE_TIMEOUT", "SERIAL_HEALTH_PROTOCOL_ERROR"])(
    "an Adalight strip whose port opens passes on %s",
    async (code) => {
        const silent = {
        ...failed,
        steps: [
          { step: "PORT_VISIBLE", pass: true, code: "PORT_VISIBLE", message: "", details: null },
          { step: "HANDSHAKE", pass: false, code, message: "", details: null },
        ],
      } as unknown as HealthCheckView;
      await renderPage({
        light: built({ firmwareProfile: "adalight" }),
        device: device({ healthChecks: { [PORT]: kept(silent, { firmwareProfile: "adalight" }) } }),
      });

      expect(screen.getByTestId("strip-health-value")).toHaveTextContent("device:strip.health.portWorks");
      expect(screen.queryByTestId("strip-health-failed")).toBeNull();
    },
  );

  it("a port lost mid-handshake says the connection was lost, with the port's own error", async () => {
    const lost: HealthCheckView = {
      pass: false,
      checkedAtUnixMs: 0,
      steps: [
        { step: "CONNECT_AND_VERIFY", pass: false, code: "SERIAL_HEALTH_IO_ERROR", message: "", details: "could not read the reply: device not configured" },
      ],
    } as unknown as HealthCheckView;
    await renderPage({ device: device({ healthChecks: { [PORT]: kept(lost) } }) });
    fireEvent.click(screen.getByTestId("strip-health-run"));

    const note = screen.getByTestId("strip-health-failed");
    expect(note).toHaveTextContent("device:healthCheck.serialHealthCodes.SERIAL_HEALTH_IO_ERROR.hint");
    expect(note).toHaveTextContent("could not read the reply: device not configured");
  });

  // `pass` is true: nothing failed. A strip that expects another speed is dark all the same.
  it("a check that heard nothing at its speed is not shown as passed", async () => {
    const silent: HealthCheckView = {
      pass: true,
      checkedAtUnixMs: 0,
      steps: [
        { step: "CONNECT_AND_VERIFY", pass: true, code: "CONNECT_OK", message: "", details: null },
        { step: "SPEED", pass: true, code: "SERIAL_SPEED_UNCONFIRMED", message: "", details: null },
      ],
    } as unknown as HealthCheckView;
    await renderPage({ device: device({ healthChecks: { [PORT]: kept(silent) } }) });

    const value = screen.getByTestId("strip-health-value");
    expect(value).toHaveTextContent("device:healthCheck.serialHealthCodes.SERIAL_SPEED_UNCONFIRMED.label");
    expect(value).not.toHaveTextContent("device:strip.health.passed");
    expect(screen.getByTestId("strip-health-unconfirmed")).toHaveTextContent(
      "device:healthCheck.serialHealthCodes.SERIAL_SPEED_UNCONFIRMED.hint",
    );
  });

  it.each([
    ["another speed", { firmwareProfile: FIRMWARE_PROFILE.ADALIGHT, serialBaud: 1_000_000 }],
    ["another firmware", { firmwareProfile: FIRMWARE_PROFILE.LUMASYNC_V1, serialBaud: 500_000 }],
  ] as const)("a check says nothing about %s picked after it, on a page opened again too", async (_, picked) => {
    const checked = { firmwareProfile: FIRMWARE_PROFILE.ADALIGHT, serialBaud: 500_000 } as const;
    const heard = {
      pass: true,
      checkedAtUnixMs: 0,
      steps: [{ step: "SPEED", pass: true, code: "SERIAL_SPEED_CONFIRMED", message: "", details: null }],
    } as unknown as HealthCheckView;
    const page = (hardware: StripHardware) => (
      <StripPage
        isActive
        light={built(hardware)}
        port={PORT}
        name="Desk strip"
        device={device({ healthChecks: { [PORT]: kept(heard, checked) } })}
      />
    );
    const value = () => screen.getByTestId("strip-health-value");
    const { rerender, unmount } = render(page(checked));
    await act(async () => {});
    expect(value()).toHaveTextContent("device:strip.health.passed");
    rerender(page(picked));
    expect(value()).toHaveTextContent("device:strip.health.never");

    unmount();
    const again = render(page(picked));
    await act(async () => {});
    expect(value()).toHaveTextContent("device:strip.health.never");
    again.rerender(page(checked));
    expect(value()).toHaveTextContent("device:strip.health.passed");
  });

  it("a check that heard the board at its speed passed", async () => {
    const heard = {
      pass: true,
      checkedAtUnixMs: 0,
      steps: [{ step: "SPEED", pass: true, code: "SERIAL_SPEED_CONFIRMED", message: "", details: null }],
    } as unknown as HealthCheckView;
    await renderPage({ device: device({ healthChecks: { [PORT]: kept(heard) } }) });

    expect(screen.getByTestId("strip-health-value")).toHaveTextContent("device:strip.health.passed");
  });

  /** The page beside the lights, with `kind` running on `targets`. */
  const lit = (dev: UseDeviceConnectionResult, kind: string, targets: string[]) => (
    <LightingControlProvider
      state={{ lightingMode: { kind }, outputTargets: targets } as unknown as LightingControlState}
      actions={{} as LightingControlActions}
    >
      <StripPage isActive light={strip()} port={PORT} name="USB strip" device={dev} />
    </LightingControlProvider>
  );

  // The running mode holds the port, so the check could only fail on a strip that is fine.
  it("a strip the lights are using is not checked; the row says why until they are off", async () => {
    const dev = device();
    const view = render(lit(dev, "ambilight", ["usb"]));
    await act(async () => {});

    expect(screen.queryByTestId("strip-health-in-use")).toBeNull();
    fireEvent.click(screen.getByTestId("strip-health-run"));
    expect(dev.runHealthCheck).not.toHaveBeenCalled();
    expect(screen.getByTestId("strip-health-in-use")).toHaveTextContent("device:strip.health.inUse");

    view.rerender(lit(dev, "off", ["usb"]));
    await waitFor(() => expect(screen.queryByTestId("strip-health-in-use")).toBeNull());
    fireEvent.click(screen.getByTestId("strip-health-run"));
    expect(dev.runHealthCheck).toHaveBeenCalledTimes(1);

    // Lit again later: nobody has asked for a check since.
    view.rerender(lit(dev, "ambilight", ["usb"]));
    expect(screen.queryByTestId("strip-health-in-use")).toBeNull();
  });

  it("lights running without the strip do not hold it", async () => {
    const dev = device();
    render(lit(dev, "ambilight", ["hue"]));
    await act(async () => {});

    fireEvent.click(screen.getByTestId("strip-health-run"));
    expect(dev.runHealthCheck).toHaveBeenCalledTimes(1);
  });

  it("a strip not connected offers no check, only its value", async () => {
    port(false);
    await renderPage();
    expect(screen.queryByTestId("strip-health-run")).toBeNull();
    expect(screen.getByTestId("strip-health-value")).toHaveTextContent("device:strip.health.never");
  });

  it("the check's busy label holds the button's place", async () => {
    await renderPage({ device: device({ isHealthChecking: true, healthCheckingPort: PORT }) });
    expect(screen.getByTestId("strip-health-run")).toHaveAttribute("aria-busy", "true");
  });

  // Every strip's page is mounted at once; the strip keeps its page when it moves to another port.
  it("shows the result and the progress of its own port only", async () => {
    const passed = { ...failed, pass: true, steps: [] } as unknown as HealthCheckView;
    const dev = device({
      healthChecks: { [PORT]: kept(passed), "/dev/cu.other": kept(failed) },
      isHealthChecking: true,
      healthCheckingPort: "/dev/cu.other",
    });
    const view = await renderPage({ device: dev });
    expect(screen.getByTestId("strip-health-value")).toHaveTextContent("device:strip.health.passed");
    expect(screen.getByTestId("strip-health-run")).not.toHaveAttribute("aria-busy");

    const moved = (port: string) => (
      <StripPage isActive light={strip("ready", { address: port })} port={port} name="USB strip" device={dev} />
    );
    view.rerender(moved("/dev/cu.other"));
    expect(screen.getByTestId("strip-health-value")).toHaveTextContent(
      "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_HANDSHAKE_TIMEOUT.label",
    );
    view.rerender(moved("/dev/cu.third"));
    expect(screen.getByTestId("strip-health-value")).toHaveTextContent("device:strip.health.never");
  });
});

describe("StripPage — opening", () => {
  it("opens on the strip's stored hardware, with nothing arriving late", async () => {
    await renderPage({ light: built({ chipType: "sk6812-rgbw", colorOrder: "grb" }) });
    expect(screen.getByTestId("strip-chip-sk6812-rgbw")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("strip-color-order-value")).toHaveTextContent("GRB");
    await act(async () => {});
    expect(screen.getByTestId("strip-chip-sk6812-rgbw")).toHaveAttribute("aria-checked", "true");
  });
});

describe("StripPage — after adding", () => {
  it("a strip just added flashes and asks on its own, once connected", async () => {
    const onAutoFlashDone = vi.fn<() => void>();
    await renderPage({ autoFlash: true, onAutoFlashDone });
    expect(await screen.findByTestId("strip-flash-question")).toBeInTheDocument();
    expect(onAutoFlashDone).toHaveBeenCalledTimes(1);
  });

  it("waits while the strip is still connecting", async () => {
    port(false);
    const onAutoFlashDone = vi.fn<() => void>();
    await renderPage({ autoFlash: true, onAutoFlashDone, light: strip("connecting") });
    await act(async () => {});
    expect(onAutoFlashDone).not.toHaveBeenCalled();
    expect(screen.queryByTestId("strip-flash-question")).toBeNull();
  });
});

describe("StripPage — the room map", () => {
  it("offers a connected strip the room map lacks, and places it on its own port", async () => {
    world.stored = { roomMap: { usbStrips: [] } } as unknown as Partial<ShellState>;
    await renderPage();

    fireEvent.click(screen.getByTestId("strip-more"));
    fireEvent.click(await screen.findByRole("button", { name: "device:strip.action.addToMap" }));
    await waitFor(() => expect(ensure).toHaveBeenCalledWith(PORT, PORT));
  });

  it("offers nothing when a placement already names the port", async () => {
    world.stored = { roomMap: { usbStrips: [{ stripId: "a", portName: PORT }] } } as unknown as Partial<ShellState>;
    await renderPage();
    await act(async () => {});

    fireEvent.click(screen.getByTestId("strip-more"));
    await screen.findByRole("button", { name: "device:strip.action.openInMap" });
    expect(screen.queryByRole("button", { name: "device:strip.action.addToMap" })).toBeNull();
  });
});

describe("StripPage — forget", () => {
  async function askToForget() {
    fireEvent.click(screen.getByTestId("strip-more"));
    fireEvent.click(await screen.findByRole("button", { name: "device:strip.action.forget" }));
    fireEvent.click(await screen.findByTestId("strip-forget-confirm-yes"));
  }

  it("forgets this strip by its id, which lets go of the port too", async () => {
    await renderPage();
    await askToForget();
    await waitFor(() => expect(forgetLight).toHaveBeenCalledExactlyOnceWith("strip-1"));
    expect(disconnectSerialPort).not.toHaveBeenCalled();
    expect(screen.queryByTestId("strip-forget-failed")).toBeNull();
  });

  // The lighting would not let go of it: it is still in the list.
  it("says so when it was not forgotten", async () => {
    forgetLight.mockImplementation(async () => answer("LIGHT_NOT_SAVED", strip()));
    await renderPage();
    await askToForget();
    expect(await screen.findByTestId("strip-forget-failed")).toBeInTheDocument();
  });
});
