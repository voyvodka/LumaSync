import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as lightsApi from "@/features/lights/lightsApi";
import type * as testPatternApi from "@/features/calibration/ledTestApi";
import type { LightDevice, LightRow } from "@/shared/contracts/lights";
import { brandRow, lightsNow, type LightWay } from "@/test/lights";

import type { LightAdding } from "../../state/useLightAdding";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, values?: { name?: string }) => (values?.name ? `${key}(${values.name})` : key) }),
}));
const api = vi.hoisted(() => ({
  blinkLight: vi.fn<typeof lightsApi.blinkLight>(),
  forgetLight: vi.fn<typeof lightsApi.forgetLight>(),
  openFirewallSettings: vi.fn<typeof lightsApi.openFirewallSettings>(),
  pairLight: vi.fn<typeof lightsApi.pairLight>(),
  reportLight: vi.fn<typeof lightsApi.reportLight>(),
  retryLight: vi.fn<typeof lightsApi.retryLight>(),
  stopPairing: vi.fn<typeof lightsApi.stopPairing>(),
  updateLight: vi.fn<typeof lightsApi.updateLight>(),
}));
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}), ...api }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));
const startLedTestPattern = vi.hoisted(() => vi.fn<typeof testPatternApi.startLedTestPattern>());
vi.mock("@/features/calibration/ledTestApi", () => ({ startLedTestPattern, stopLedTestPattern: () => new Promise(() => {}) }));
vi.mock("@/features/mode/state/lightingControl", () => ({ useEndedTestRun: () => null }));

import { BrandLightPage, type BrandLightRow } from "../BrandLightPage";

const DEVICE: LightDevice = { called: "Govee", partKind: null, model: "H619A", shape: "chain", sides: null, settings: {}, counts: [], countFrom: "device", hint: null, confirmed: true, colorOrder: null };
const row = (way: LightWay, patch: Partial<LightRow> = {}, device: Partial<LightDevice> = {}) =>
  brandRow(way, { on: way !== "off", afterOff: "turnOff", deviceName: null, ...patch, device: { ...DEVICE, ...device } }) as BrandLightRow;
const says = <T extends string>(code: T) => ({ status: { code, message: "", details: null }, snapshot: lightsNow() });
const adding = (): LightAdding => ({
  busy: null,
  problems: {},
  add: vi.fn<LightAdding["add"]>(),
  move: vi.fn<LightAdding["move"]>(),
  addAt: vi.fn<LightAdding["addAt"]>(async (_address, id) => ({ kind: "added", id: id! })),
  forgetProblem: () => {},
  stayHere: () => {},
  done: () => {},
});
const onShowPlace = vi.fn<() => void>();
const work = adding();
const page = (light: BrandLightRow) => <BrandLightPage isActive light={light} name="Masa" adding={work} onSwitch={async () => {}} onShowPlace={onShowPlace} onChangeDevice={() => {}} />;
const open = (light: BrandLightRow) => render(page(light));
const click = async (testId: string) => {
  fireEvent.click(screen.getByTestId(testId));
  await act(async () => {});
};
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  api.updateLight.mockImplementation(async () => says("LIGHT_UPDATED"));
  api.retryLight.mockImplementation(async () => says("LIGHT_RETRYING"));
  api.stopPairing.mockImplementation(async () => lightsNow());
});
afterEach(() => vi.useRealTimers());

it("has three rows where the light says everything itself, and leads to the room for its place", async () => {
  open(row("lit"));
  expect(screen.getByTestId("light-device")).toHaveTextContent("Govee · H619A");
  expect(screen.getByTestId("light-state")).toHaveTextContent("lights:state.lit");
  expect(screen.getByTestId("light-place")).toHaveTextContent("device:light.place.none");
  for (const own of ["light-zones", "light-universe", "wled-address", "strip-color-order", "strip-chip"]) expect(screen.queryByTestId(own)).toBeNull();
  await click("light-show-place");
  expect(onShowPlace).toHaveBeenCalledOnce();
  await click("hue-off-behavior-restore");
  expect(api.updateLight).toHaveBeenCalledExactlyOnceWith("bars", { afterOff: "restore" });
});

it("asks nothing of a light that has nothing to go back to", () => {
  open(row("lit", { afterOff: null }));
  expect(screen.queryByTestId("hue-off-behavior-restore")).toBeNull();
});

describe("in trouble", () => {
  it.each<[string, BrandLightRow, string, string]>([
    ["does not answer", row("unreachable"), "lights:state.unreachable", "device:strip.action.retry"],
    ["is another app's", row("usedElsewhere"), "lights:state.usedElsewhere", "device:light.take"],
    ["lets nobody in", row("needsPermission"), "lights:state.needsPermission", "device:light.showHow"],
    ["has lost its key", row("repair"), "lights:state.repair", "setup:connect"],
    // The last run's trouble is all that is known of one that waits for a mode.
    ["was not reached by the last mode", row("ready", { reason: "noAnswer" }), "lights:state.unreachable", "device:strip.action.retry"],
  ])("a light that %s has one word and one thing to do", (_how, light, word, action) => {
    open(light);
    expect(screen.getByTestId("light-state")).toHaveTextContent(word);
    expect(screen.getByTestId("light-action")).toHaveTextContent(action);
    expect(screen.queryByTestId("light-blink")).toBeNull();
  });

  it("shows what to allow, tries again from there, and goes back once it was allowed", async () => {
    const view = open(row("needsPermission"));
    await click("light-action");
    expect(screen.getByTestId("step")).toHaveTextContent("setup:wish.inGovee");
    await click("permit-try");
    expect(api.retryLight).toHaveBeenCalledExactlyOnceWith("bars");
    // The try itself says nothing yet, and one that failed leaves the page where it is.
    for (const way of ["connecting", "needsPermission", "connecting"] as const) {
      view.rerender(page(row(way)));
      expect(screen.getByTestId("step")).toBeInTheDocument();
    }
    view.rerender(page(row("ready")));
    expect(screen.getByTestId("brand-light-page")).toBeInTheDocument();
    expect(screen.getByRole("heading")).toHaveFocus();
  });

  it("is connected anew by its button, by its id", async () => {
    api.pairLight.mockResolvedValue(says("LIGHT_PAIRED"));
    open(row("repair", { brand: "nanoleaf" }));
    await click("light-action");
    expect(api.pairLight).toHaveBeenCalledExactlyOnceWith({ id: "bars" });
    expect(screen.getByTestId("brand-light-page")).toBeInTheDocument();
  });
});

describe("what only its brand has", () => {
  it("asks for the sections of a model no table has, among those it can have", async () => {
    open(row("lit", {}, { countFrom: "user", counts: [10, 15], hint: "setZoneCount" }));
    expect(screen.getByTestId("light-zones")).toHaveTextContent("device:light.sectionsAsk");
    await click("light-zones-value");
    fireEvent.click(screen.getByRole("option", { name: "15" }));
    // The list shows the pick before it closes.
    await wait(400);
    expect(api.updateLight).toHaveBeenCalledExactlyOnceWith("bars", { settings: { zones: 15 } });
  });

  it("keeps the count of a light from a table to itself until it is wrong", () => {
    const view = open(row("lit", {}, { countFrom: "table", counts: [10, 15] }));
    expect(screen.queryByTestId("light-zones")).toBeNull();
    view.rerender(page(row("lit", {}, { countFrom: "table", counts: [10, 15], hint: "setZoneCount" })));
    expect(screen.getByTestId("light-zones")).toBeInTheDocument();
  });

  it("has the address and the numbers of one that never answers, and takes none that is not one", async () => {
    open(row("lit", { brand: "sacn", address: "10.0.0.9", deviceZones: 60 }, { countFrom: "user", settings: { zones: 60, universe: 1 }, confirmed: false }));
    const zones = screen.getByTestId("light-zones-input");
    fireEvent.change(zones, { target: { value: "0" } });
    fireEvent.blur(zones);
    expect(zones).toHaveValue("60");
    expect(api.updateLight).not.toHaveBeenCalled();
    fireEvent.change(zones, { target: { value: "90" } });
    fireEvent.blur(zones);
    expect(api.updateLight).toHaveBeenCalledExactlyOnceWith("bars", { settings: { zones: 90 } });
    fireEvent.change(screen.getByTestId("wled-address-input"), { target: { value: "10.0.0.10" } });
    await click("wled-address-add");
    expect(work.addAt).toHaveBeenCalledExactlyOnceWith("10.0.0.10", "bars", { brand: "sacn", settings: { zones: 60, universe: 1 } });
    expect(screen.getByTestId("strip-color-order")).toBeInTheDocument();
  });
});

it("leads to Windows' page while the firewall keeps it out, and is itself again once it is let in", async () => {
  const view = open(row("unreachable", { state: "blocked", reason: "allowInFirewall" }));
  await click("light-action");
  api.openFirewallSettings.mockImplementation(async () => says("FIREWALL_SETTINGS_OPENED"));
  await click("permit-open");
  expect(api.openFirewallSettings).toHaveBeenCalledOnce();
  // Nothing is said of a light that is asked, and the step is still the firewall's.
  view.rerender(page(row("connecting")));
  expect(screen.getByTestId("step")).toHaveTextContent("setup:wish.firewall");
  view.rerender(page(row("lit")));
  expect(screen.getByTestId("brand-light-page")).toBeInTheDocument();
});

it("finds the order of its colours by trying, and shows the one it has until then", async () => {
  startLedTestPattern.mockImplementation(async () => ({ active: true, previewOnly: false, runId: 3, status: { code: "LED_TEST_PATTERN_STARTED", message: "", details: null } }));
  const strip = { brand: "ddp", address: "10.0.0.9", deviceZones: 60 } as const;
  const view = open(row("lit", strip, { colorOrder: "brg" }));
  expect(screen.getByTestId("strip-color-order-value")).toHaveTextContent("BRG");
  await click("strip-color-order-identify");
  expect(startLedTestPattern).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pattern: { kind: "channelProbe", slot: 0 }, lights: ["bars"] }));
  view.unmount();
  // Nobody knows it: no value is shown for it, and it can be picked.
  const unknown = open(row("lit", strip));
  expect(screen.getByTestId("strip-color-order-value")).toHaveTextContent("–");
  expect(screen.queryByTestId("strip-color-order-identify")).toBeNull();
  unknown.unmount();
  // One that is off or not there has nothing to show.
  for (const way of ["off", "unreachable"] as const) {
    const { unmount } = open(row(way, strip, { colorOrder: "brg" }));
    expect(screen.queryByTestId("strip-color-order-identify"), way).toBeNull();
    unmount();
  }
});

it("shows the very text of a report, for what the user sees last", async () => {
  api.reportLight.mockImplementation(async (_id, seen) => ({ ...says("LIGHT_REPORTED"), text: `Seen: ${seen}` }));
  open(row("lit"));
  await click("light-more");
  fireEvent.click(screen.getByText("device:light.report.title"));
  await wait(400);
  expect(screen.queryByTestId("light-report-text")).toBeNull();
  await click("report-dark");
  await click("report-late");
  expect(screen.getByTestId("light-report-text")).toHaveTextContent("Seen: late");
  expect(new URL(screen.getByTestId("light-report-open").getAttribute("href")!).searchParams.get("body")).toContain("Seen: late");
  await click("brand-light-back");
  expect(screen.getByRole("heading")).toHaveFocus();
  expect(within(screen.getByTestId("brand-light-page")).getByRole("heading")).toHaveTextContent("Masa");
});
