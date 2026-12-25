import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSY_MIN_MS } from "@/shared/lib/useHeldFlag";

import { WLED_STATUS, type WledCommandStatus, type WledDeviceInfo } from "@/shared/contracts/device";
import type * as lightsApi from "@/features/lights/lightsApi";
import type { LightRow } from "@/shared/contracts/lights";
import { lightsNow, stripRow, type LightWay } from "@/test/lights";

import type { WledConnectDeps } from "../../state/useWledConnect";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/features/persistence/shellStore", () => ({
  // The colour row reads the store; it is not what these tests are about, so its read never lands.
  shellStore: { update: async () => ({}), load: () => new Promise(() => {}), onSaved: () => () => undefined },
}));
vi.mock("../../state/stripFlash", async (importActual) => ({
  ...(await importActual<typeof import("../../state/stripFlash")>()),
  flashStrip: async () => "lit" as const,
}));

const { retryLight, forgetLight } = vi.hoisted(() => ({
  retryLight: vi.fn<typeof lightsApi.retryLight>(),
  forgetLight: vi.fn<typeof lightsApi.forgetLight>(),
}));
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}), retryLight, forgetLight }));

import { localOutputs } from "../../state/localOutputsStore";
import { markStripLit } from "../../state/stripFlash";
import { WledStripPage, type WledStripPageProps } from "../WledStripPage";

const IP = "192.168.1.42";
const DEVICE: WledDeviceInfo = { ip: IP, ledCount: 120, name: "Panel" };
const ok = (code: string): WledCommandStatus => ({ code, message: "", details: null }) as WledCommandStatus;

const strip = (way: LightWay = "ready", patch: Partial<LightRow> = {}): LightRow =>
  stripRow(way, { id: "strip-2", brand: "wled", address: IP, deviceZones: 120, ...patch });
const answer = <T extends string>(code: T) => ({ status: { code, message: "", details: null }, snapshot: lightsNow(strip()) });

function wled(overrides: Partial<WledStripPageProps["wled"]> = {}): WledStripPageProps["wled"] {
  return {
    activeWledIp: IP,
    savedSink: { ip: IP, port: 4048, ledCount: 120, protocol: "ddp" },
    markConnected: vi.fn<(device: WledDeviceInfo) => Promise<void>>(async () => {}),
    ...overrides,
  };
}

function connectDeps(discovered: WledCommandStatus, bound = ok(WLED_STATUS.CONNECT_OK)): Required<WledConnectDeps> {
  return {
    discover: vi.fn<NonNullable<WledConnectDeps["discover"]>>(async () => ({
      status: discovered,
      devices: discovered.code === WLED_STATUS.DISCOVERY_OK ? [DEVICE] : [],
    })),
    connect: vi.fn<NonNullable<WledConnectDeps["connect"]>>(async () => ({ status: bound })),
  };
}

function renderPage(props: Partial<WledStripPageProps> = {}) {
  return render(<WledStripPage isActive light={strip()} ip={IP} primary name="WLED 192.168.1.42" wled={wled()} {...props} />);
}

beforeEach(() => {
  markStripLit("strip-2", true);
  retryLight.mockReset().mockImplementation(async () => answer("LIGHT_RETRYING"));
  forgetLight.mockReset().mockImplementation(async () => answer("LIGHT_FORGOTTEN"));
});
afterEach(() => {
  vi.useRealTimers();
});

/** A press holds its busy face for `BUSY_MIN_MS`, and the answer shows after it. The clock is
 *  stepped past it: waiting it out left a loaded run too little of the query's own time. */
async function pressAndSettle(testId: string) {
  vi.useFakeTimers();
  fireEvent.click(screen.getByTestId(testId));
  await act(() => vi.advanceTimersByTimeAsync(BUSY_MIN_MS));
  vi.useRealTimers();
}

describe("WledStripPage", () => {
  it("a bound device reads Connected, with the LED count it reported", () => {
    renderPage();
    expect(screen.getByTestId("strip-state")).toHaveTextContent("device:strip.state.connected");
    expect(screen.getByTestId("strip-flash")).toBeInTheDocument();
    expect(screen.getByTestId("strip-led-count")).toHaveTextContent("device:strip.ledCountValue");
    // WLED owns its chip and order: no hardware rows.
    expect(screen.queryByTestId("strip-chip")).toBeNull();
    expect(screen.queryByTestId("strip-color-order")).toBeNull();
  });

  it("tries a device the launch gave up once more, with what it answered under it", async () => {
    renderPage({ light: strip("unreachable", { state: "blocked", detail: WLED_STATUS.PROTOCOL_MISMATCH }), wled: wled({ activeWledIp: null }) });
    expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.unreachable");
    // It did answer: "it doesn't answer" would be wrong.
    expect(screen.getByTestId("strip-why")).toHaveTextContent("device:page.wled.status.protocolMismatch");
    await pressAndSettle("strip-connect");
    expect(retryLight).toHaveBeenCalledExactlyOnceWith("strip-2");
  });

  // One device is held at a time: `retry_light` refuses the other, and the press did nothing.
  it("connects one beside the device that is bound as the user's own, in its place", async () => {
    const deps = connectDeps(ok(WLED_STATUS.DISCOVERY_UNREACHABLE));
    const sink = wled({ activeWledIp: "192.168.1.57" });
    renderPage({ light: strip("off", { on: true }), wled: sink, connectDeps: deps });
    expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.notConnected");
    await pressAndSettle("strip-connect");
    expect(retryLight).not.toHaveBeenCalled();
    expect(screen.getByTestId("wled-connect-failed")).toHaveTextContent("device:page.wled.status.discoveryUnreachable");

    vi.mocked(deps.discover).mockResolvedValue({ status: ok(WLED_STATUS.DISCOVERY_OK), devices: [DEVICE] });
    await pressAndSettle("strip-connect");
    expect(sink.markConnected).toHaveBeenCalledExactlyOnceWith(DEVICE);
  });

  // Its switch on Lights is held beside a strip that is on, and Blink could only fail.
  it("connects one that is off and not bound as the user's own, and says what came of it", async () => {
    const deps = connectDeps(ok(WLED_STATUS.DISCOVERY_UNREACHABLE));
    const sink = wled({ activeWledIp: null });
    renderPage({ light: strip("off"), primary: false, wled: sink, connectDeps: deps });
    expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.off");
    expect(screen.queryByTestId("strip-flash")).toBeNull();
    expect(screen.getByTestId("strip-connect")).toHaveTextContent("device:strip.action.connect");

    await pressAndSettle("strip-connect");
    expect(retryLight).not.toHaveBeenCalled();
    expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.off");
    expect(screen.getByTestId("wled-connect-failed")).toHaveTextContent("device:page.wled.status.discoveryUnreachable");
    expect(screen.getByTestId("strip-connect")).toHaveTextContent("device:strip.action.retry");

    vi.mocked(deps.discover).mockResolvedValue({ status: ok(WLED_STATUS.DISCOVERY_OK), devices: [DEVICE] });
    await pressAndSettle("strip-connect");
    expect(sink.markConnected).toHaveBeenCalledExactlyOnceWith(DEVICE);
    expect(screen.getByTestId("strip-connect")).toHaveTextContent("device:strip.action.connect");
  });

  // What was wrong then is over once it was connected, from here or not.
  it("says nothing of an old try after the strip was connected and switched off again", async () => {
    const deps = connectDeps(ok(WLED_STATUS.DISCOVERY_UNREACHABLE));
    const away = wled({ activeWledIp: null });
    const page = (light: LightRow, sink: WledStripPageProps["wled"]) => (
      <WledStripPage isActive light={light} ip={IP} primary={false} name="Panel" wled={sink} connectDeps={deps} />
    );
    const off = strip("off", { enabled: false });
    const { rerender } = render(page(off, away));
    await pressAndSettle("strip-connect");
    expect(screen.getByTestId("wled-connect-failed")).toBeInTheDocument();

    rerender(page(strip("ready"), wled()));
    rerender(page(off, away));
    expect(screen.getByTestId("strip-connect")).toHaveTextContent("device:strip.action.connect");
    await waitFor(() => expect(screen.queryByTestId("wled-connect-failed")).toBeNull());
  });

  // Blink left no way to turn it on: its switch on Lights is held beside a strip that is on.
  it("offers to connect one that is switched off by itself, bound or not", () => {
    renderPage({ light: strip("off", { enabled: false }) });
    expect(screen.queryByTestId("strip-flash")).toBeNull();
    expect(screen.getByTestId("strip-connect")).toHaveTextContent("device:strip.action.connect");
  });

  it("blinks one the outputs leave out, and says what the launch heard of one that does not answer", () => {
    const off = strip("off");
    const { rerender } = renderPage({ light: off });
    expect(screen.getByTestId("strip-flash")).toBeInTheDocument();

    act(() => {
      localOutputs.ingest({
        revision: 1,
        outputs: [],
        driven: null,
        wledRestore: { ip: IP, status: ok(WLED_STATUS.DISCOVERY_TIMEOUT) },
      });
    });
    rerender(<WledStripPage isActive light={off} ip={IP} primary={false} name="Panel" wled={wled({ activeWledIp: null })} />);
    expect(screen.queryByTestId("strip-flash")).toBeNull();
    expect(screen.getByTestId("wled-connect-failed")).toHaveTextContent("device:page.wled.status.discoveryTimeout");

    // Bound, and it has stopped answering.
    act(() => {
      localOutputs.ingest({
        revision: 2,
        outputs: [{ kind: "wled", ip: IP, ledCount: 120, connected: true, reachable: false }],
        driven: null,
        wledRestore: null,
      });
    });
    rerender(<WledStripPage isActive light={off} ip={IP} primary={false} name="Panel" wled={wled()} />);
    expect(screen.getByTestId("strip-connect")).toBeInTheDocument();
    expect(screen.queryByTestId("strip-flash")).toBeNull();
  });

  // A router hands out new addresses; without a place to type one, the only way on was to forget it. UDP
  // never fails the binding either, so one that moved while the app runs stays bound to its old address.
  it.each([
    ["the launch gave up", strip("unreachable", { state: "blocked" })],
    ["stopped answering", strip("unreachable", { reason: null })],
  ])("a device that %s can be given its new address, and keeps its strip", async (_when, light) => {
    const moved: WledDeviceInfo = { ip: "192.168.1.77", ledCount: 120, name: "Panel" };
    const deps = connectDeps(ok(WLED_STATUS.DISCOVERY_OK));
    vi.mocked(deps.discover).mockResolvedValue({ status: ok(WLED_STATUS.DISCOVERY_OK), devices: [moved] });
    const sink = wled();
    const { rerender } = renderPage({ wled: sink, connectDeps: deps });
    expect(screen.queryByTestId("wled-address")).toBeNull();

    const page = (primary: boolean) => (
      <WledStripPage isActive light={light} ip={IP} primary={primary} name="Panel" wled={sink} connectDeps={deps} />
    );
    rerender(page(true));
    const row = screen.getByTestId("wled-address");
    expect(row).toHaveTextContent("device:strip.add.newAddress");
    fireEvent.change(within(row).getByTestId("wled-address-input"), { target: { value: moved.ip } });
    fireEvent.click(within(row).getByTestId("wled-address-add"));
    await waitFor(() => expect(sink.markConnected).toHaveBeenCalledWith(moved));
  });

  // The address is saved on the first strip that is on, and would have moved that one.
  it("asks no new address for a device that is not the first strip", () => {
    renderPage({ light: strip("unreachable"), primary: false });
    expect(screen.queryByTestId("wled-address")).toBeNull();
  });

  it("Forget asks first, beside the menu, and a refusal is told", async () => {
    forgetLight.mockImplementation(async () => answer("LIGHT_NOT_SAVED"));
    renderPage();

    fireEvent.click(screen.getByTestId("strip-more"));
    fireEvent.click(await screen.findByRole("button", { name: "device:strip.action.forget" }));
    expect(forgetLight).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId("strip-forget-confirm-yes"));

    await waitFor(() => expect(forgetLight).toHaveBeenCalledWith("strip-2"));
    expect(await screen.findByTestId("strip-forget-failed")).toBeInTheDocument();
  });

  it("a strip just added flashes and asks on its own", async () => {
    const onAutoFlashDone = vi.fn<() => void>();
    renderPage({ autoFlash: true, onAutoFlashDone });
    expect(await screen.findByTestId("strip-flash-question")).toBeInTheDocument();
    expect(onAutoFlashDone).toHaveBeenCalledTimes(1);
  });

  it("Check sends one test frame to the bound device and says what it found", async () => {
    const checkBridge = vi.fn<NonNullable<WledStripPageProps["checkBridge"]>>(async () => ({
      status: ok(WLED_STATUS.REALTIME_PORT_MISMATCH),
    }));
    renderPage({ checkBridge });

    expect(screen.getByTestId("strip-health-value")).toHaveTextContent("device:strip.health.never");
    await pressAndSettle("strip-health-run");

    expect(checkBridge).toHaveBeenCalledWith({ ip: IP, ledCount: 120 });
    expect(screen.getByTestId("strip-health-failed")).toHaveTextContent(
      "device:page.wled.status.realtimePortMismatch",
    );
    expect(screen.getByTestId("strip-health-value")).toHaveTextContent("device:strip.health.problem");
  });

  it("a check that rejects says why, whatever shape the rejection has", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const checkBridge = vi.fn<NonNullable<WledStripPageProps["checkBridge"]>>(async () => Promise.reject({ message: "socket closed" }));
    renderPage({ checkBridge });

    await pressAndSettle("strip-health-run");
    const note = screen.getByTestId("strip-health-failed");
    fireEvent.click(within(note).getByRole("button", { name: "device:strip.codeTip" }));

    expect(await screen.findByText("socket closed")).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it("a device not bound offers no check: the test needs the sink running", () => {
    renderPage({ wled: wled({ activeWledIp: null }) });
    expect(screen.queryByTestId("strip-health-run")).toBeNull();
  });

  it("Forget is the last thing in the menu, as on the Hue page", async () => {
    renderPage({ onNavigateToRoomMap: () => {} });
    fireEvent.click(screen.getByTestId("strip-more"));
    await screen.findByRole("button", { name: "device:strip.action.forget" });
    const items = screen.getAllByRole("button").filter((button) => button.closest("[role=dialog]") !== null);
    expect(items[items.length - 1]).toHaveAccessibleName("device:strip.action.forget");
  });
});

