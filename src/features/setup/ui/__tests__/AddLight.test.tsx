import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as addLight from "@/features/device/state/addLight";
import { useLightAdding } from "@/features/device/state/useLightAdding";
import type { DevicePort } from "@/features/device/types";
import type { UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";
import { hueState, noBridge } from "@/features/hue/ui/__tests__/hueFixture";
import type * as lightsApi from "@/features/lights/lightsApi";
import { lightsStore } from "@/features/lights/state/lightsStore";
import type * as hueAreasApi from "@/features/hue/hueAreasApi";
import type { FoundLight, LightRow, LightsSnapshot } from "@/shared/contracts/lights";
import { __resetSessionStateForTests } from "@/shared/lib/useSessionState";
import { foundUsb, foundWled, lightsFound } from "@/test/lights";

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
vi.mock("@/features/shell/windowVisibilityApi", () => ({ getMainWindowVisibility: () => Promise.resolve({ visible: true }) }));
vi.mock("@/features/shell/windowVisibilityEventsApi", () => ({
  listenMainWindowVisibility: () => {
    return Promise.resolve(() => {});
  },
}));

import { AddLight } from "../AddLight";

const SALON = { id: "bridge-9", name: "Salon", ip: "10.0.0.2" };
const onDone = vi.fn<(id: string) => void>();
const onOpenHue = vi.fn<() => void>();
const onSettled = vi.fn<() => void>();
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
  return <AddLight isActive title="Add" hue={without()} adding={adding} onOpenHue={onOpenHue} onDone={onSettled} {...props} />;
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
    await waitFor(() => expect(onDone).toHaveBeenCalledExactlyOnceWith("strip-2", false));
    expect(work.addFound).toHaveBeenCalledExactlyOnceWith("usb:COM4");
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
});

