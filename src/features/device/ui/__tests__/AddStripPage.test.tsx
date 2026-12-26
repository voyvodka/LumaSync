import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as lightsApi from "@/features/lights/lightsApi";
import { lightsStore, useFoundLights } from "@/features/lights/state/lightsStore";
import type { FoundLight, LightsSnapshot } from "@/shared/contracts/lights";
import type { MainWindowVisibility } from "@/shared/contracts/shell";
import { foundUsb, foundWled, lightsFound, lightsNow, stripRow } from "@/test/lights";

import type * as addLight from "../../state/addLight";
import type { AddOutcome } from "../../state/addLight";
import { useLightAdding } from "../../state/useLightAdding";
import type { DevicePort } from "../../types";
import type { NamedLight } from "../AddStripRows";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, values?: { name?: string }) => (values?.name ? `${key}(${values.name})` : key) }),
}));
const { api, work } = vi.hoisted(() => ({
  api: { start: vi.fn<typeof lightsApi.startLightSearch>(), stop: vi.fn<typeof lightsApi.stopLightSearch>() },
  work: { addFound: vi.fn<typeof addLight.addFound>(), moveOnto: vi.fn<typeof addLight.moveOnto>(), addAt: vi.fn<typeof addLight.addAt>() },
}));
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}), startLightSearch: api.start, stopLightSearch: api.stop }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));
vi.mock("../../state/addLight", () => work);
let pushWindow: ((visibility: MainWindowVisibility) => void) | null = null;
vi.mock("@/features/shell/windowVisibilityApi", () => ({ getMainWindowVisibility: () => Promise.resolve({ visible: true }) }));
vi.mock("@/features/shell/windowVisibilityEventsApi", () => ({
  listenMainWindowVisibility: (handler: (visibility: MainWindowVisibility) => void) => {
    pushWindow = handler;
    return Promise.resolve(() => {});
  },
}));

import { AddStripPage } from "../AddStripPage";

const SHELF: NamedLight = { light: stripRow("notConnected", { id: "shelf", address: "COM8" }), name: "Shelf" };
const onDone = vi.fn<(id: string, added: boolean) => void>();
let searching: LightsSnapshot["search"] = "listening";
let there: FoundLight[] = [];

const now = () => lightsFound(there, [], searching);
const event = () => act(() => void lightsStore.ingest(now()));

type Props = Partial<React.ComponentProps<typeof AddStripPage>>;
function Page(props: Props) {
  const adding = useLightAdding(onDone);
  return (
    <AddStripPage isActive title="Add" found={useFoundLights()} otherPorts={[]} adding={adding} lightNamed={(id) => (id === "shelf" ? SHELF : null)} {...props} />
  );
}

async function renderPage(found: FoundLight[] = [], props: Props = {}) {
  there = found;
  act(() => void lightsStore.ingest(now()));
  const view = render(<Page {...props} />);
  await act(async () => {});
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
  searching = "listening";
  there = [];
  for (const each of Object.values(work)) each.mockReset().mockResolvedValue({ kind: "asked" });
  api.start.mockImplementation(async () => now());
  api.stop.mockImplementation(async () => lightsNow());
});
afterEach(() => vi.useRealTimers());

describe("AddStripPage", () => {
  it("with nothing plugged in, says where a controller will show", async () => {
    await renderPage();
    expect(screen.getByTestId("add-strip-usb")).toHaveTextContent("device:strip.add.usbNone");
    expect(screen.queryByTestId("found-port")).toBeNull();
  });

  it("lists what is no light yet, each with its own Add, and nothing of the lights that are", async () => {
    await renderPage([foundUsb("COM3", { lightId: "desk" }), foundUsb("COM4"), foundWled("10.0.0.5", { lightId: "panel" }), foundWled("10.0.0.6")]);
    expect(screen.getAllByTestId("found-port").map((row) => row.textContent)).toEqual([expect.stringContaining("COM4")]);
    expect(screen.getAllByTestId("found-wled").map((row) => row.textContent)).toEqual([expect.stringContaining("WLED 10.0.0.6")]);
    fireEvent.click(screen.getByTestId("found-port-add"));
    expect(work.addFound).toHaveBeenCalledExactlyOnceWith("usb:COM4");
    await act(async () => {});
  });

  // They explain an empty list without inviting a click.
  it("folds the ports LumaSync will not open, named only when asked", async () => {
    const other = (portName: string): DevicePort => ({ portName, isSupported: false });
    await renderPage([], { otherPorts: [other("/dev/cu.Bluetooth-Incoming-Port"), other("/dev/cu.debug-console")] });
    const row = screen.getByTestId("add-strip-other-ports");
    expect(row).toHaveTextContent("2");
    const toggle = within(row).getByRole("button", { name: "device:strip.add.show" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAccessibleName("device:strip.add.hide");
    expect(within(row).getByText("cu.Bluetooth-Incoming-Port")).toBeInTheDocument();
  });

  // Each opens a device, and a press more would open another one meanwhile.
  it("while one is added every other Add waits, Enter included", async () => {
    let answer!: (outcome: AddOutcome) => void;
    work.addFound.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await renderPage([foundUsb("COM4"), foundWled("10.0.0.6")]);
    vi.useFakeTimers();
    fireEvent.click(screen.getByTestId("found-port-add"));
    expect(screen.getByTestId("found-port-add")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("found-wled-add")).toBeDisabled();
    const input = screen.getByTestId("wled-address-input");
    fireEvent.change(input, { target: { value: "10.0.0.9" } });
    expect(screen.getByTestId("wled-address-add")).toBeDisabled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(work.addAt).not.toHaveBeenCalled();

    await act(async () => answer({ kind: "added", id: "strip-2" }));
    expect(onDone).toHaveBeenCalledExactlyOnceWith("strip-2", true);
    act(() => void vi.runOnlyPendingTimers());
    expect(screen.getByTestId("found-wled-add")).toBeEnabled();
  });

  it("says under the row why it was not added, until the next try", async () => {
    work.addFound.mockResolvedValue({ kind: "problem", problem: { message: "lights:why.portInUse", code: "CONNECT_IO_ERROR" } });
    await renderPage([foundUsb("COM4"), foundUsb("COM5")]);
    fireEvent.click(screen.getAllByTestId("found-port-add")[0]!);
    const note = await screen.findByTestId("found-failed");
    expect(screen.getAllByTestId("found-port")[0]).toContainElement(note);
    expect(note).toHaveTextContent("lights:why.portInUse");
    fireEvent.click(within(note).getByRole("button", { name: "device:strip.codeTip" }));
    expect(await screen.findByText("CONNECT_IO_ERROR")).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe("AddStripPage: is this the same strip?", () => {
  const maybe = foundUsb("COM9", { maybeLightId: "shelf" });

  it("asks it of the one that is missing, and gives it the port on a yes", async () => {
    work.moveOnto.mockResolvedValue({ kind: "added", id: "shelf" });
    await renderPage([maybe]);
    expect(screen.getByTestId("found-question")).toHaveTextContent("device:strip.add.same.usb(Shelf)");
    expect(screen.queryByTestId("found-port-add")).toBeNull();
    fireEvent.click(screen.getByTestId("found-same"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("shelf", true));
    expect(work.moveOnto).toHaveBeenCalledExactlyOnceWith("shelf", "usb:COM9");
    expect(work.addFound).not.toHaveBeenCalled();
  });

  it("makes a new light of it on a no", async () => {
    work.addFound.mockResolvedValue({ kind: "added", id: "strip-3" });
    await renderPage([maybe]);
    fireEvent.click(screen.getByTestId("found-new"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("strip-3", true));
    expect(work.moveOnto).not.toHaveBeenCalled();
  });

  it.each([
    [stripRow("noController", { id: "shelf", brand: null }), "device:strip.add.same.noController(Shelf)"],
    [stripRow("unreachable", { id: "shelf", brand: "wled" }), "device:strip.add.same.wled(Shelf)"],
  ])("asks it in the words of what is missing", async (light, question) => {
    await renderPage([maybe], { lightNamed: () => ({ light, name: "Shelf" }) });
    expect(screen.getByTestId("found-question")).toHaveTextContent(question);
  });
});

describe("AddStripPage for one strip", () => {
  it("gives that strip what is found and what is typed, and asks nothing", async () => {
    work.moveOnto.mockResolvedValue({ kind: "added", id: "desk" });
    work.addAt.mockResolvedValue({ kind: "added", id: "desk" });
    await renderPage([foundUsb("COM9", { maybeLightId: "shelf" })], { into: "desk" });
    expect(screen.queryByTestId("found-question")).toBeNull();
    // It is there already: it gets a device, and none is added.
    expect(screen.getByTestId("found-port-add")).toHaveTextContent("device:strip.action.connect");
    fireEvent.click(screen.getByTestId("found-port-add"));
    expect(work.moveOnto).toHaveBeenCalledExactlyOnceWith("desk", "usb:COM9");

    fireEvent.change(screen.getByTestId("wled-address-input"), { target: { value: " 10.0.0.9 " } });
    await waitFor(() => expect(screen.getByTestId("wled-address-add")).toBeEnabled());
    fireEvent.click(screen.getByTestId("wled-address-add"));
    expect(work.addAt).toHaveBeenCalledExactlyOnceWith("10.0.0.9", "desk");
    await act(async () => {});
  });

  it("has a way back while the strip still has its own", async () => {
    const onCancel = vi.fn<() => void>();
    await renderPage([], { into: "desk", onCancel });
    fireEvent.click(screen.getByTestId("add-strip-cancel"));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("AddStripPage: the address", () => {
  it("catches a mistyped one before anything is asked", async () => {
    await renderPage();
    fireEvent.change(screen.getByTestId("wled-address-input"), { target: { value: "not an ip" } });
    fireEvent.click(screen.getByTestId("wled-address-add"));
    expect(screen.getByText("device:page.wled.invalidIp")).toBeInTheDocument();
    expect(work.addAt).not.toHaveBeenCalled();
  });

  it("keeps what was typed when nothing answers, and empties once a row asks about it", async () => {
    work.addAt.mockResolvedValueOnce({ kind: "problem", problem: { message: "device:page.wled.status.discoveryTimeout", code: "LIGHT_NO_ANSWER" } });
    await renderPage();
    const input = screen.getByTestId("wled-address-input");
    fireEvent.change(input, { target: { value: "10.0.0.5" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByTestId("wled-address-failed")).toHaveTextContent("device:page.wled.status.discoveryTimeout");
    expect(input).toHaveValue("10.0.0.5");

    work.addAt.mockResolvedValueOnce({ kind: "asked" });
    await waitFor(() => expect(screen.getByTestId("wled-address-add")).toBeEnabled());
    fireEvent.click(screen.getByTestId("wled-address-add"));
    await waitFor(() => expect(input).toHaveValue(""));
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe("AddStripPage: the search", () => {
  it("runs while the page is open, is asked again before Rust ends it, and ends with the page", async () => {
    vi.useFakeTimers();
    const view = await renderPage();
    expect(api.start).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(api.start).toHaveBeenCalledTimes(2);
    view.rerender(<Page isActive={false} />);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(api.stop).toHaveBeenCalledTimes(1);
    expect(api.start).toHaveBeenCalledTimes(2);
  });

  // In the tray or minimised the page stays mounted, and each ask bought the search another 30 s.
  it("rests while the window is not on screen, and asks at once when it is again", async () => {
    vi.useFakeTimers();
    await renderPage();
    const show = (visible: boolean) => act(async () => pushWindow!({ visible }));
    await show(false);
    expect(api.stop).toHaveBeenCalledTimes(1);
    api.start.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(api.start).not.toHaveBeenCalled();
    await show(true);
    expect(api.start).toHaveBeenCalledTimes(1);
  });

  it("says it searches, then that nothing is there, and lists what turns up later", async () => {
    searching = "searching";
    vi.useFakeTimers();
    await renderPage();
    const row = screen.getByTestId("wled-browse");
    expect(row).toHaveTextContent("device:strip.add.searching");
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    searching = "listening";
    event();
    expect(row).toHaveTextContent("device:strip.add.noneFound");
    // It goes on by itself: there is nothing to press.
    expect(within(row).queryByRole("button")).toBeNull();
    there = [foundWled("10.0.0.5")];
    event();
    expect(screen.getByTestId("found-wled")).toHaveTextContent("WLED 10.0.0.5");
  });

  it("says there is no other when the one that answers is a light already", async () => {
    await renderPage([foundWled("10.0.0.5", { lightId: "panel" })]);
    await waitFor(() => expect(screen.getByTestId("wled-browse")).toHaveTextContent("device:strip.add.noneOther"));
  });

  it.each([
    ["failed", "device:strip.add.searchFailed", true],
    ["unsupported", "device:strip.add.noSearch", false],
  ] as const)("a search that is %s says that, not that nothing is there", async (state, words, again) => {
    searching = state;
    await renderPage();
    const row = screen.getByTestId("wled-browse");
    await waitFor(() => expect(row).toHaveTextContent(words));
    expect(within(row).getByRole("status")).toHaveTextContent("device:strip.add.typeAddress");
    expect(screen.queryByTestId("wled-browse-again") !== null).toBe(again);
  });

  it("keeps the focus on Search again while it searches, and asks once", async () => {
    searching = "failed";
    await renderPage();
    const again = await screen.findByTestId("wled-browse-again");
    searching = "searching";
    again.focus();
    fireEvent.click(again);
    await waitFor(() => expect(screen.getByTestId("wled-browse")).toHaveTextContent("device:strip.add.searching"));
    expect(again).toHaveFocus();
    expect(again).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(again);
    expect(api.start).toHaveBeenCalledTimes(2);
  });
});
