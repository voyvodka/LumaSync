import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as addLight from "@/features/device/state/addLight";
import { useLightAdding } from "@/features/device/state/useLightAdding";
import type { DevicePort } from "@/features/device/types";
import type { UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";
import { hueState, noBridge, runtime } from "@/features/hue/ui/__tests__/hueFixture";
import type * as lightsApi from "@/features/lights/lightsApi";
import { lightsStore } from "@/features/lights/state/lightsStore";
import type * as hueAreasApi from "@/features/hue/hueAreasApi";
import type { HueAreaReadResult } from "@/shared/contracts/hueAreas";
import type { FoundLight, LightRow, LightsSnapshot } from "@/shared/contracts/lights";
import type { MainWindowVisibility } from "@/shared/contracts/shell";
import { __resetSessionStateForTests } from "@/shared/lib/useSessionState";
import { foundUsb, foundWled, lightsFound, stripRow } from "@/test/lights";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, values?: { name?: string }) => (values?.name ? `${key}(${values.name})` : key) }),
}));
const { api, areas, work, os, serial } = vi.hoisted(() => ({
  areas: { read: vi.fn<typeof hueAreasApi.readHueArea>() },
  api: { start: vi.fn<typeof lightsApi.startLightSearch>(), stop: vi.fn<typeof lightsApi.stopLightSearch>() },
  work: { addFound: vi.fn<typeof addLight.addFound>(), moveOnto: vi.fn<typeof addLight.moveOnto>(), addAt: vi.fn<typeof addLight.addAt>() },
  os: { name: "Windows" },
  serial: { ports: [] as DevicePort[] },
}));
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}), startLightSearch: api.start, stopLightSearch: api.stop }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));
vi.mock("@/features/hue/hueAreasApi", () => ({ readHueArea: areas.read }));
vi.mock("@/features/device/state/addLight", () => work);
vi.mock("@/features/device/useSerialPorts", () => ({ useSerialPorts: () => ({ ports: serial.ports }) }));
vi.mock("@/shared/lib/issueReport", () => ({ detectOsName: () => os.name }));
let pushWindow: ((visibility: MainWindowVisibility) => void) | null = null;
vi.mock("@/features/shell/windowVisibilityApi", () => ({ getMainWindowVisibility: () => Promise.resolve({ visible: true }) }));
vi.mock("@/features/shell/windowVisibilityEventsApi", () => ({
  listenMainWindowVisibility: (handler: (visibility: MainWindowVisibility) => void) => {
    pushWindow = handler;
    return Promise.resolve(() => {});
  },
}));

import { AddLight } from "../AddLight";

const SALON = { id: "bridge-9", name: "Salon", ip: "10.0.0.2" };
const onDone = vi.fn<(id: string) => void>();
const onOpenHue = vi.fn<() => void>();
const onHueDone = vi.fn<() => void>();
const discover = vi.fn<UseHueOnboardingResult["discover"]>();
const pair = vi.fn<UseHueOnboardingResult["pair"]>();
const selectBridge = vi.fn<UseHueOnboardingResult["selectBridge"]>();
const submitManualIp = vi.fn<UseHueOnboardingResult["submitManualIp"]>();

let searching: LightsSnapshot["search"] = "listening";
let there: { found: FoundLight[]; lights: LightRow[] } = { found: [], lights: [] };
const now = () => lightsFound(there.found, there.lights, searching);
const event = () => act(() => void lightsStore.ingest(now()));

type Props = Partial<React.ComponentProps<typeof AddLight>>;
const without = (overrides: Partial<UseHueOnboardingResult> = {}) => hueState({ ...noBridge, credentials: null, bridges: [], discover, pair, selectBridge, submitManualIp, ...overrides });

function Page(props: Props) {
  const adding = useLightAdding(onDone);
  return <AddLight isActive title="Add" hue={without()} adding={adding} onOpenHue={onOpenHue} onHueDone={onHueDone} {...props} />;
}

async function renderPage(found: FoundLight[] = [], lights: LightRow[] = [], props: Props = {}) {
  there = { found, lights };
  event();
  const view = render(<Page {...props} />);
  await act(async () => {});
  return view;
}

const row = (key: string) => screen.getAllByTestId("found-row").find((each) => each.dataset.row === key)!;
const press = (key: string) => within(row(key)).getByTestId("found-press");

beforeEach(() => {
  vi.clearAllMocks();
  __resetSessionStateForTests();
  searching = "listening";
  os.name = "Windows";
  serial.ports = [];
  for (const each of Object.values(work)) each.mockReset().mockResolvedValue({ kind: "asked" });
  api.start.mockImplementation(async () => now());
  api.stop.mockImplementation(async () => now());
  discover.mockResolvedValue(undefined);
  pair.mockResolvedValue(undefined);
  submitManualIp.mockResolvedValue(null);
});
afterEach(() => vi.useRealTimers());

describe("the list", () => {
  it("has a row with one button for each device that is no light yet, and for a bridge", async () => {
    await renderPage([foundUsb("COM3", { lightId: "desk" }), foundUsb("COM4"), foundWled("10.0.0.6")], [], { hue: without({ bridges: [SALON] }) });
    expect(screen.getAllByTestId("found-row").map(({ dataset }) => dataset.row)).toEqual(["usb:COM4", "wled:10.0.0.6", "bridge:bridge-9"]);
    expect(press("usb:COM4")).toHaveAccessibleName("setup:lightNamed(setup:row.usb)");
    expect(press("bridge:bridge-9")).toHaveAccessibleName("setup:connectNamed(Philips Hue)");
    // Two boards have one name, so the button says which it is.
    expect(press("usb:COM4")).toHaveAccessibleDescription("CH340 · COM4");
    work.addFound.mockResolvedValue({ kind: "added", id: "strip-2" });
    fireEvent.click(press("usb:COM4"));
    await waitFor(() => expect(onDone).toHaveBeenCalledExactlyOnceWith("strip-2"));
    expect(work.addFound).toHaveBeenCalledExactlyOnceWith("usb:COM4");
  });

  // Each opens a device, and a press more would open another one meanwhile.
  it("holds every other row while one is at work", async () => {
    let answer!: (outcome: addLight.AddOutcome) => void;
    work.addFound.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const onInHand = vi.fn<(inHand: boolean) => void>();
    await renderPage([foundUsb("COM4"), foundWled("10.0.0.6")], [], { onInHand });
    fireEvent.click(press("usb:COM4"));
    expect(press("usb:COM4")).toHaveAttribute("aria-busy", "true");
    // Held without letting go of the focus that the press brought.
    press("usb:COM4").focus();
    expect(press("usb:COM4")).toHaveFocus();
    expect(press("wled:10.0.0.6")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(press("wled:10.0.0.6"));
    expect(work.addFound).toHaveBeenCalledTimes(1);
    expect(onInHand).toHaveBeenLastCalledWith(true);
    await act(async () => answer({ kind: "added", id: "strip-2" }));
    await waitFor(() => expect(press("wled:10.0.0.6")).not.toHaveAttribute("aria-disabled"));
    // Told by an effect, which React runs after the paint that let the row go.
    await waitFor(() => expect(onInHand).toHaveBeenLastCalledWith(false));
  });

  it("keeps a row that failed, with a word, the reason behind ⓘ and another try", async () => {
    work.addFound.mockResolvedValue({ kind: "problem", problem: { word: "lights:state.openFailed", message: "lights:why.portInUse", code: "CONNECT_IO_ERROR" } });
    await renderPage([foundUsb("COM4"), foundUsb("COM5")]);
    fireEvent.click(press("usb:COM4"));
    await waitFor(() => expect(row("usb:COM4")).toHaveTextContent("lights:state.openFailed"));
    expect(row("usb:COM5")).not.toHaveTextContent("lights:state.openFailed");
    expect(press("usb:COM4")).toHaveAccessibleName("setup:againNamed(setup:row.usb)");
    expect(screen.getByTestId("add-light-says")).toHaveTextContent("setup:row.usb: lights:state.openFailed");
    fireEvent.click(within(row("usb:COM4")).getByRole("button", { name: "device:strip.codeTip" }));
    expect(await screen.findByText(/lights:why\.portInUse/)).toHaveTextContent("CONNECT_IO_ERROR");
    expect(onDone).not.toHaveBeenCalled();
  });

  it("says what has to be done where nothing is there, only after the first round, and looks on", async () => {
    vi.useFakeTimers();
    searching = "searching";
    await renderPage();
    expect(screen.queryByTestId("nothing-found")).toBeNull();
    searching = "listening";
    event();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByTestId("nothing-found")).toHaveTextContent("setup:missing.usb.title");
    expect(screen.getByTestId("search-dots")).toBeInTheDocument();
    there.found = [foundWled("10.0.0.5")];
    event();
    expect(screen.queryByTestId("nothing-found")).toBeNull();
    expect(row("wled:10.0.0.5")).toBeInTheDocument();
  });

  it.each([
    ["failed", true],
    ["unsupported", false],
  ] as const)("a search that is %s says that", async (state, again) => {
    searching = state;
    await renderPage();
    expect(screen.getByTestId("search-trouble")).toHaveTextContent(`setup:search.${state}`);
    expect(screen.queryByTestId("search-dots")).toBeNull();
    expect(screen.queryByTestId("search-again") !== null).toBe(again);
    if (!again) return;
    fireEvent.click(screen.getByTestId("search-again"));
    expect(api.start).toHaveBeenCalledTimes(2);
    await act(async () => {});
  });
});

describe("the search", () => {
  // The list looks by itself, and nobody pressed anything for it.
  it("asks no server, goes on while the page is seen, and rests while it is not", async () => {
    vi.useFakeTimers();
    const view = await renderPage();
    expect(discover.mock.calls).toEqual([[{ localOnly: true }]]);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(discover).toHaveBeenCalledTimes(3);
    expect(discover.mock.calls.every(([options]) => options?.localOnly === true)).toBe(true);
    expect(api.start).toHaveBeenCalledTimes(2);
    await act(async () => pushWindow!({ visible: false }));
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(discover).toHaveBeenCalledTimes(3);
    await act(async () => pushWindow!({ visible: true }));
    expect(discover).toHaveBeenCalledTimes(4);
    view.rerender(<Page isActive={false} />);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(discover).toHaveBeenCalledTimes(4);
  });

  it("waits for a press on macOS, whose question it would raise, unless a light on the network is there", async () => {
    os.name = "macOS";
    const view = await renderPage();
    expect(discover).not.toHaveBeenCalled();
    expect(api.start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("ask-network"));
    await act(async () => {});
    expect(discover).toHaveBeenCalledTimes(1);
    expect(api.start).toHaveBeenCalledTimes(1);
    view.unmount();
    __resetSessionStateForTests();
    await renderPage([], [stripRow("lit", { id: "panel", brand: "wled", address: "10.0.0.5" })]);
    expect(screen.queryByTestId("ask-network")).toBeNull();
    expect(discover).toHaveBeenCalledTimes(2);
  });
});

describe("before a press takes something away", () => {
  const tv = stripRow("lit", { id: "tv", name: "TV" });

  it("asks whether the lights that cannot run beside it may go off", async () => {
    await renderPage([foundWled("10.0.0.6")], [tv]);
    fireEvent.click(press("wled:10.0.0.6"));
    expect(screen.getByTestId("found-question")).toHaveTextContent("setup:goesOff.one(TV)");
    fireEvent.click(screen.getByTestId("found-no"));
    expect(work.addFound).not.toHaveBeenCalled();
    fireEvent.click(press("wled:10.0.0.6"));
    fireEvent.click(await screen.findByTestId("found-yes"));
    expect(work.addFound).toHaveBeenCalledExactlyOnceWith("wled:10.0.0.6");
    await act(async () => {});
  });

  it("asks whether it is the one that is missing, and gives that one the port on a yes", async () => {
    const shelf = stripRow("notConnected", { id: "shelf", name: "Shelf", address: "COM8" });
    await renderPage([foundUsb("COM9", { maybeLightId: "shelf" })], [tv, shelf]);
    fireEvent.click(press("usb:COM9"));
    expect(screen.getByTestId("found-question")).toHaveTextContent("setup:same.question(Shelf)setup:same.usb");
    expect(screen.getByTestId("found-same")).toHaveFocus();
    fireEvent.click(screen.getByTestId("found-same"));
    expect(work.moveOnto).toHaveBeenCalledExactlyOnceWith("shelf", "usb:COM9");
    await act(async () => {});
    await waitFor(() => expect(press("usb:COM9")).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(press("usb:COM9"));
    fireEvent.click(await screen.findByTestId("found-new"));
    expect(work.addFound).toHaveBeenCalledExactlyOnceWith("usb:COM9");
    await act(async () => {});
  });

  it("says what goes off after the answer that does it, and has a way out of both", async () => {
    const shelf = stripRow("notConnected", { id: "shelf", name: "Shelf", brand: "wled", address: "10.0.0.8", on: false });
    await renderPage([foundWled("10.0.0.6", { maybeLightId: "shelf" })], [tv, shelf]);
    const ask = () => fireEvent.click(press("wled:10.0.0.6"));
    ask();
    expect(screen.getByTestId("found-question")).not.toHaveTextContent("setup:goesOff");
    fireEvent.click(screen.getByTestId("found-no"));
    ask();
    fireEvent.click(await screen.findByTestId("found-new"));
    expect(screen.getByTestId("found-question")).toHaveTextContent("setup:goesOff.one(TV)");
    expect(screen.getByTestId("found-yes")).toHaveFocus();
    fireEvent.click(screen.getByTestId("found-no"));
    expect(work.addFound).not.toHaveBeenCalled();
    // It asks from the start again, and the one that is off turns nothing off.
    ask();
    fireEvent.click(await screen.findByTestId("found-same"));
    expect(work.moveOnto).toHaveBeenCalledExactlyOnceWith("shelf", "wled:10.0.0.6");
    await act(async () => {});
  });

  // The page could not stop a stream on the bridge it replaces.
  it("asks before another bridge takes the place of the paired one, and waits while Hue runs on that", async () => {
    const paired = { bridges: [{ id: "bridge-1", ip: "10.0.0.1", name: "Old" }, SALON], discover, pair };
    const view = await renderPage([], [], { hue: hueState(paired) });
    expect(screen.getAllByTestId("found-row")).toHaveLength(1);
    fireEvent.click(press("bridge:bridge-9"));
    expect(pair).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("found-yes"));
    expect(pair).toHaveBeenCalledExactlyOnceWith("bridge-9");
    view.unmount();
    await renderPage([], [], { hue: hueState({ ...paired, runtimeStatus: runtime("Running", "HUE_STREAM_RUNNING") }) });
    expect(press("bridge:bridge-9")).toHaveAttribute("aria-disabled", "true");
    expect(row("bridge:bridge-9")).toHaveTextContent("setup:replaceBridge.running");
  });
});

describe("for one strip", () => {
  it("gives it what is found, asks nothing, and leaves bridges out", async () => {
    work.moveOnto.mockResolvedValue({ kind: "added", id: "desk" });
    const onCancel = vi.fn<() => void>();
    await renderPage([foundUsb("COM9", { maybeLightId: "shelf" })], [], { into: "desk", onCancel, hue: without({ bridges: [SALON] }) });
    expect(screen.getAllByTestId("found-row")).toHaveLength(1);
    expect(discover).not.toHaveBeenCalled();
    fireEvent.click(press("usb:COM9"));
    expect(work.moveOnto).toHaveBeenCalledExactlyOnceWith("desk", "usb:COM9");
    await act(async () => {});
    fireEvent.click(screen.getByTestId("add-light-cancel"));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("a light the list does not show", () => {
  const open = () => fireEvent.click(screen.getByTestId("not-in-list"));
  const ask = async (address: string) => {
    fireEvent.change(screen.getByTestId("address-input"), { target: { value: address } });
    fireEvent.keyDown(screen.getByTestId("address-input"), { key: "Enter" });
    await act(async () => {});
  };
  const nobody: addLight.AddOutcome = { kind: "problem", problem: { word: "setup:notAdded", message: "device:page.wled.status.discoveryTimeout", code: "LIGHT_NO_ANSWER" } };

  it("asks Philips' server only here, moves focus, and leads back", async () => {
    await renderPage([foundUsb("COM4")]);
    open();
    expect(discover).toHaveBeenLastCalledWith();
    expect(screen.getByRole("heading", { name: "setup:notInList.title" })).toHaveFocus();
    // What stood in the list does not stand here again; what turns up now does.
    expect(screen.queryByTestId("found-row")).toBeNull();
    there.found = [foundUsb("COM4"), foundWled("10.0.0.6")];
    event();
    expect(screen.getAllByTestId("found-row")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("add-light-back"));
    expect(screen.getAllByTestId("found-row")).toHaveLength(2);
    await act(async () => {});
  });

  it("asks nobody at what is no address", async () => {
    await renderPage();
    open();
    await ask("not an ip");
    expect(screen.getByTestId("address-says")).toHaveTextContent("device:page.wled.invalidIp");
    expect(work.addAt).not.toHaveBeenCalled();
  });

  it("keeps what was typed when nobody answers", async () => {
    work.addAt.mockResolvedValue(nobody);
    await renderPage();
    open();
    await ask("10.0.0.5");
    expect(submitManualIp).toHaveBeenCalledExactlyOnceWith("10.0.0.5");
    expect(screen.getByTestId("address-says")).toHaveTextContent("setup:address.nobody");
    expect(screen.getByTestId("address-input")).toHaveValue("10.0.0.5");
  });

  it("goes on by itself with the bridge that answers there", async () => {
    work.addAt.mockResolvedValue(nobody);
    submitManualIp.mockResolvedValue(SALON);
    await renderPage();
    open();
    await ask("10.0.0.2");
    expect(pair).toHaveBeenCalledExactlyOnceWith("bridge-9");
    expect(screen.getByTestId("bridge-button")).toBeInTheDocument();
  });

  // An address typed for a lamp paired another bridge in the place of the one in use.
  it("asks before a bridge at a typed address takes the place of the paired one", async () => {
    work.addAt.mockResolvedValue(nobody);
    submitManualIp.mockResolvedValue(SALON);
    await renderPage([], [], { hue: hueState({ bridges: [{ id: "bridge-1", ip: "10.0.0.1", name: "Old" }, SALON], discover, pair, selectBridge, submitManualIp }) });
    open();
    await ask("10.0.0.2");
    expect(pair).not.toHaveBeenCalled();
    expect(selectBridge).toHaveBeenCalledExactlyOnceWith(null);
    expect(screen.getByTestId("add-light")).toHaveAttribute("data-step", "list");
    await waitFor(() => expect(press("bridge:bridge-9")).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(press("bridge:bridge-9"));
    expect(screen.getByTestId("found-question")).toHaveTextContent("setup:replaceBridge.question");
  });

  it("goes back to the list where the press on it has something to ask", async () => {
    await renderPage([], [stripRow("lit", { id: "tv" })]);
    open();
    await ask("10.0.0.6");
    const asksFirst = work.addAt.mock.calls[0]![2]!;
    expect(asksFirst(foundWled("10.0.0.6"))).toBe(true);
    expect(screen.getByTestId("add-light")).toHaveAttribute("data-step", "list");
  });

  it("tries a USB board nobody knows after a question, and names no port of the computer's own", async () => {
    serial.ports = [
      { portName: "COM3", isSupported: false, vid: 0x303a, pid: 0x4001, serialNumber: "7CDFA1" },
      { portName: "COM1", isSupported: false },
      { portName: "COM4", isSupported: true, vid: 0x1a86, pid: 0x7523 },
    ];
    await renderPage();
    open();
    const unknown = screen.getByTestId("unknown-usb");
    expect(within(unknown).getAllByRole("listitem")).toHaveLength(1);
    expect(unknown).toHaveTextContent("COM3");
    fireEvent.click(press("usb:COM3"));
    expect(screen.getByTestId("found-question")).toHaveTextContent("setup:unknown.question");
    fireEvent.click(screen.getByTestId("found-no"));
    expect(work.addFound).not.toHaveBeenCalled();
    fireEvent.click(press("usb:COM3"));
    await act(async () => void fireEvent.click(screen.getByTestId("found-yes")));
    expect(work.addFound).toHaveBeenCalledExactlyOnceWith("usb:COM3", { vid: 0x303a, pid: 0x4001, serialNumber: "7CDFA1" });
    await act(async () => {});
  });

  const UNKNOWN = { portName: "COM3", isSupported: false, vid: 0x303a, pid: 0x4001 };
  const BOARD = { vid: 0x303a, pid: 0x4001, serialNumber: null };

  it("gives a board nobody knows to the strip that is asked for, or that is on its port already", async () => {
    serial.ports = [UNKNOWN];
    const own = await renderPage([], [stripRow("noController", { id: "desk", address: "COM3" })]);
    open();
    fireEvent.click(press("usb:COM3"));
    await act(async () => void fireEvent.click(screen.getByTestId("found-yes")));
    expect(work.moveOnto).toHaveBeenLastCalledWith("desk", "usb:COM3", BOARD);
    own.unmount();
    await renderPage([], [stripRow("lit", { id: "shelf", address: "COM9" })], { into: "shelf" });
    open();
    fireEvent.click(press("usb:COM3"));
    await act(async () => void fireEvent.click(screen.getByTestId("found-yes")));
    expect(work.moveOnto).toHaveBeenLastCalledWith("shelf", "usb:COM3", BOARD);
    expect(work.addFound).not.toHaveBeenCalled();
  });

  it("asks a second time where another light goes off for the board", async () => {
    serial.ports = [UNKNOWN];
    await renderPage([], [stripRow("lit", { id: "panel", brand: "wled", address: "10.0.0.5" })]);
    open();
    fireEvent.click(press("usb:COM3"));
    await act(async () => void fireEvent.click(screen.getByTestId("found-yes")));
    expect(work.addFound).not.toHaveBeenCalled();
    expect(screen.getByTestId("found-question")).toHaveTextContent("setup:goesOff.one");
    await act(async () => void fireEvent.click(screen.getByTestId("found-yes")));
    expect(work.addFound).toHaveBeenCalledExactlyOnceWith("usb:COM3", BOARD);
  });
});

describe("the bridge's button", () => {
  const status = (code: string) => ({ code, message: "", details: null }) as UseHueOnboardingResult["status"];
  const waiting = { bridges: [SALON], selectedBridgeId: SALON.id, selectedBridge: SALON, isPairing: true };

  // Signify's terms ask for both in writing before the lights are used.
  it("says what the terms ask for beside the button, for two seconds at least, and goes on by itself", async () => {
    vi.useFakeTimers();
    const view = await renderPage([], [], { hue: without({ bridges: [SALON] }) });
    fireEvent.click(press("bridge:bridge-9"));
    expect(pair).toHaveBeenCalledExactlyOnceWith("bridge-9");
    view.rerender(<Page hue={without(waiting)} />);
    expect(screen.getByTestId("bridge-button")).toHaveTextContent("hue:pair.safetyNote");
    const key = { ...waiting, isPairing: false, credentials: { username: "u", clientKey: "k" }, credentialState: "valid" as const };
    // Its areas are still asked for: the page after this one would open unread.
    view.rerender(<Page hue={without({ ...key, areasRead: false, status: status("HUE_PAIRING_OK") })} />);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(onOpenHue).not.toHaveBeenCalled();
    view.rerender(<Page hue={without({ ...key, areasRead: true })} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(onOpenHue).toHaveBeenCalledTimes(1);
  });

  it("stays to be read where the button was pressed at once", async () => {
    vi.useFakeTimers();
    const view = await renderPage([], [], { hue: without({ bridges: [SALON] }) });
    fireEvent.click(press("bridge:bridge-9"));
    view.rerender(<Page hue={without({ ...waiting, isPairing: false, credentials: { username: "u", clientKey: "k" }, credentialState: "valid", areasRead: true })} />);
    await act(() => vi.advanceTimersByTimeAsync(1_900));
    expect(onOpenHue).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(onOpenHue).toHaveBeenCalledTimes(1);
  });

  it("goes on, and not back, once the bridge has given its key", async () => {
    const view = await renderPage([], [], { hue: without({ bridges: [SALON] }) });
    fireEvent.click(press("bridge:bridge-9"));
    view.rerender(<Page hue={without({ ...waiting, isPairing: false, credentials: { username: "u", clientKey: "k" }, credentialState: "valid", areasRead: true })} />);
    fireEvent.click(screen.getByTestId("add-light-back"));
    expect(selectBridge).not.toHaveBeenCalled();
    expect(onOpenHue).toHaveBeenCalledTimes(1);
    await act(async () => {});
  });

  // What was asked for was "press the button", with nothing left to notice it.
  it.each([
    ["the key could not be kept", { credentials: { username: "u", clientKey: "k" }, credentialState: "needs_repair" as const, status: status("HUE_PAIRING_FAILED") }, "over"],
    ["the run never began", { status: null }, "over"],
    ["the key is being saved", { credentials: { username: "u", clientKey: "k" }, credentialState: "valid" as const, areasRead: false, status: status("HUE_PAIRING_OK") }, "waiting"],
  ])("asks for the button only while something listens: %s", async (_when, hue, how) => {
    const view = await renderPage([], [], { hue: without({ bridges: [SALON] }) });
    fireEvent.click(press("bridge:bridge-9"));
    view.rerender(<Page hue={without({ ...waiting, isPairing: false, ...hue })} />);
    expect(screen.queryByTestId("bridge-again") !== null).toBe(how === "over");
  });

  it("goes back to the list once another bridge is shown", async () => {
    const view = await renderPage([], [], { hue: without({ bridges: [SALON] }) });
    fireEvent.click(press("bridge:bridge-9"));
    view.rerender(<Page hue={without(waiting)} />);
    view.rerender(<Page hue={without({ bridges: [SALON], selectedBridgeId: "bridge-1" })} />);
    expect(screen.getByTestId("add-light")).toHaveAttribute("data-step", "list");
    await act(async () => {});
  });

  it.each([
    ["HUE_PAIRING_LINK_BUTTON_NOT_PRESSED", "hue:state.pairingTimedOut"],
    ["HUE_PAIRING_FAILED", "hue:state.pairingFailed"],
  ])("says how it ended (%s), and tries again", async (code, words) => {
    const view = await renderPage([], [], { hue: without({ bridges: [SALON] }) });
    fireEvent.click(press("bridge:bridge-9"));
    view.rerender(<Page hue={without({ ...waiting, isPairing: false, credentialState: "needs_repair", status: status(code) })} />);
    expect(screen.getByTestId("bridge-says")).toHaveTextContent(words);
    fireEvent.click(screen.getByTestId("bridge-again"));
    expect(pair).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByTestId("add-light-back"));
    // The run ends, and what was paired before comes back.
    expect(selectBridge).toHaveBeenCalledExactlyOnceWith(null);
    expect(screen.getByTestId("add-light")).toHaveAttribute("data-step", "list");
    await act(async () => {});
  });
});

describe("a Hue room", () => {
  const paired = (overrides: Partial<UseHueOnboardingResult> = {}) => hueState({ bridges: [SALON], selectedBridgeId: SALON.id, selectedBridge: SALON, selectedAreaId: null, selectedArea: null, discover, ...overrides });
  const room = (name: string, count: number, taken = count) => ({
    roomId: name,
    name,
    areaName: name,
    serviceIds: Array.from({ length: taken }, (_, at) => `${name}-${at}`),
    lightCount: count,
  });
  const read = (rooms: HueAreaReadResult["rooms"]): HueAreaReadResult => ({ status: { code: "HUE_AREA_READ", message: "", details: null }, area: null, lights: [], rooms, suggestedName: null, areaIds: [] });

  // Paired in a session that ended before a room was chosen: its row had gone from the list.
  it("is asked for where the bridge is paired already", async () => {
    areas.read.mockResolvedValue(read([room("Hall", 14, 10), room("Bed", 2), room("Bath", 0)]));
    await renderPage([], [], { hue: paired() });
    fireEvent.click(press("bridge:bridge-9"));
    expect(pair).not.toHaveBeenCalled();
    expect(await screen.findByRole("heading", { name: "setup:rooms.which" })).toBeInTheDocument();
    await waitFor(() => expect(row("room:Hall")).toHaveTextContent("setup:rooms.some"));
    expect(press("room:Bed")).toHaveAccessibleName("setup:lightNamed(Bed)");
    expect(within(row("room:Bath")).queryByRole("button")).toBeNull();
    expect(row("room:Bath")).toHaveTextContent("setup:rooms.none");
    fireEvent.click(screen.getByTestId("add-light-back"));
    expect(row("bridge:bridge-9")).toBeInTheDocument();
    await act(async () => {});
  });

  // The list failed right after the pairing, and "Reading…" stood there for good.
  it("says so when the areas were not listed, and asks for them again", async () => {
    areas.read.mockResolvedValue(read([room("Hall", 2), room("Bed", 2)]));
    const refreshAreas = vi.fn<UseHueOnboardingResult["refreshAreas"]>(async () => {});
    const view = await renderPage([], [], { hue: paired({ areasRead: false, refreshAreas }) });
    fireEvent.click(press("bridge:bridge-9"));
    await waitFor(() => expect(screen.getByTestId("rooms-say")).toHaveTextContent("hue:areaEdit.says.notRead"));
    refreshAreas.mockClear();
    fireEvent.click(screen.getByTestId("rooms-again"));
    expect(refreshAreas).toHaveBeenCalledTimes(1);
    view.rerender(<Page hue={paired({ refreshAreas })} />);
    await waitFor(() => expect(row("room:Hall")).toBeInTheDocument());
  });

  it("offers to pair a bridge that refuses the key", async () => {
    areas.read.mockResolvedValue({ ...read([]), status: { code: "AUTH_INVALID_RE_PAIR_REQUIRED", message: "", details: null } });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const view = await renderPage([], [], { hue: paired({ pair }) });
    fireEvent.click(press("bridge:bridge-9"));
    await act(async () => {});
    view.rerender(<Page hue={paired({ pair, credentialState: "needs_repair" })} />);
    fireEvent.click(screen.getByTestId("rooms-pair"));
    expect(pair).toHaveBeenCalledExactlyOnceWith("bridge-9");
    expect(screen.getByTestId("bridge-button")).toBeInTheDocument();
  });

  it("goes back to the list when another page is opened over it", async () => {
    areas.read.mockReturnValue(new Promise(() => {}));
    const view = await renderPage([], [], { hue: paired() });
    fireEvent.click(press("bridge:bridge-9"));
    expect(screen.getByTestId("add-light")).toHaveAttribute("data-step", "rooms");
    view.rerender(<Page hue={paired()} isActive={false} />);
    expect(screen.getByTestId("add-light")).toHaveAttribute("data-step", "list");
  });

  it("offers to read again while the bridge is silent", async () => {
    areas.read.mockResolvedValue({ ...read([]), status: { code: "HUE_AREA_NOT_REACHED", message: "", details: null } });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await renderPage([], [], { hue: paired() });
    fireEvent.click(press("bridge:bridge-9"));
    expect(await screen.findByTestId("rooms-say")).toHaveTextContent("hue:areaEdit.says.notRead");
    areas.read.mockResolvedValue(read([room("Hall", 2), room("Bed", 2)]));
    fireEvent.click(screen.getByTestId("rooms-again"));
    await waitFor(() => expect(row("room:Hall")).toBeInTheDocument());
  });
});
