import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLightAdding } from "@/features/device/state/useLightAdding";
import type { UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";
import { hueState, noBridge } from "@/features/hue/ui/__tests__/hueFixture";
import type * as lightsApi from "@/features/lights/lightsApi";
import { lightsStore } from "@/features/lights/state/lightsStore";
import type { FoundLight, LightBrand, LightDevice, LightRow, LightsSnapshot, PairLightStatusCode } from "@/shared/contracts/lights";
import { __resetSessionStateForTests } from "@/shared/lib/useSessionState";
import { brandRow, foundUsb, foundWled, lightsFound } from "@/test/lights";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, values?: { name?: string }) => (values?.name ? `${key}(${values.name})` : key) }),
}));
const api = vi.hoisted(() => ({
  addLight: vi.fn<typeof lightsApi.addLight>(),
  blinkFound: vi.fn<typeof lightsApi.blinkFound>(),
  blinkLight: vi.fn<typeof lightsApi.blinkLight>(),
  findLightAt: vi.fn<typeof lightsApi.findLightAt>(),
  forgetLight: vi.fn<typeof lightsApi.forgetLight>(),
  getLightBrands: vi.fn<typeof lightsApi.getLightBrands>(),
  openFirewallSettings: vi.fn<typeof lightsApi.openFirewallSettings>(),
  pairLight: vi.fn<typeof lightsApi.pairLight>(),
  replaceLight: vi.fn<typeof lightsApi.replaceLight>(),
  updateLight: vi.fn<typeof lightsApi.updateLight>(),
  startLightSearch: vi.fn<typeof lightsApi.startLightSearch>(),
  stopLightSearch: vi.fn<typeof lightsApi.stopLightSearch>(),
  stopPairing: vi.fn<typeof lightsApi.stopPairing>(),
}));
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}), ...api }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));
vi.mock("@/features/device/useSerialPorts", () => ({ useSerialPorts: () => ({ ports: [] }) }));
vi.mock("@/features/persistence/shellStore", () => ({ shellStore: { load: async () => ({}) } }));
vi.mock("@/shared/lib/issueReport", () => ({ detectOsName: () => "Windows" }));
vi.mock("@/features/shell/windowVisibilityApi", () => ({ getMainWindowVisibility: () => Promise.resolve({ visible: true }) }));
vi.mock("@/features/shell/windowVisibilityEventsApi", () => ({ listenMainWindowVisibility: () => Promise.resolve(() => {}) }));

import { AddLight } from "../AddLight";

const OFFERED: LightBrand[] = ["govee", "nanoleaf", "wiz", "ddp", "skydimo", "awa"];
const GOVEE = foundWled("10.0.0.7", { foundId: "govee:1", brands: ["govee"], deviceName: null, model: "H619A" });
const PANELS = foundWled("10.0.0.8", { foundId: "nanoleaf:1", brands: ["nanoleaf"], deviceName: "Shapes", needs: "pairing" });
const KIT = foundUsb("COM9", { foundId: "usb:COM9", brands: ["skydimo", "awa"] });
const device = (confirmed: boolean): LightDevice => ({ called: "Govee", partKind: null, model: null, shape: "chain", sides: null, settings: {}, counts: [], countFrom: null, hint: null, confirmed, colorOrder: null });

const onDone = vi.fn<(id: string) => void>();
const discover = vi.fn<UseHueOnboardingResult["discover"]>(async () => {});
let there: { found: FoundLight[]; lights: LightRow[] } = { found: [], lights: [] };
const now = (): LightsSnapshot => ({ ...lightsFound(there.found, there.lights), offered: OFFERED });
const found = (...lights: FoundLight[]) => {
  there = { ...there, found: lights };
  act(() => void lightsStore.ingest(now()));
};
const says = <T extends string>(code: T, details: string | null = null) => ({ status: { code, message: "", details }, snapshot: now() });

function Page(props: Partial<Parameters<typeof AddLight>[0]>) {
  const adding = useLightAdding(onDone);
  const hue = hueState({ ...noBridge, credentials: null, bridges: [], discover });
  return <AddLight isActive title="Add" hue={hue} adding={adding} onOpenHue={() => {}} onDone={() => {}} {...props} />;
}
async function open(...lights: FoundLight[]) {
  there = { found: [], lights: [] };
  found(...lights);
  const view = render(<Page />);
  await act(async () => {});
  return view;
}
const click = async (testId: string) => {
  fireEvent.click(screen.getByTestId(testId));
  await act(async () => {});
};
const openBrand = async (brand: string) => {
  await click("not-in-list");
  await click(`brand-${brand}`);
};
const pressRow = async (key: string) => {
  const row = screen.getAllByTestId("found-row").find((each) => each.dataset.row === key)!;
  fireEvent.click(within(row).getByTestId("found-press"));
  await act(async () => {});
};
const step = () => screen.getByTestId("add-light").dataset.step;
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  __resetSessionStateForTests();
  api.getLightBrands.mockResolvedValue(OFFERED.map((brand) => ({ brand, offered: true, reachable: brand !== "awa", way: "found" })));
  api.startLightSearch.mockImplementation(async () => now());
  api.stopLightSearch.mockImplementation(async () => now());
  api.stopPairing.mockImplementation(async () => now());
  api.blinkLight.mockImplementation(async () => says("LIGHT_BLINKED"));
  api.forgetLight.mockImplementation(async () => says("LIGHT_FORGOTTEN"));
  api.addLight.mockImplementation(async (foundId) => {
    const brand = there.found.find((each) => each.foundId === foundId)!.brands[0]!;
    there = { ...there, lights: [brandRow("ready", { id: "new", brand, on: true, device: device(brand !== "ddp") })] };
    return { ...says("LIGHT_ADDED"), lightId: "new", reason: null };
  });
});
afterEach(() => vi.useRealTimers());

describe("a brand that is not in the list", () => {
  it("is one of those this computer reaches, beside USB, WLED and Hue, by its name", async () => {
    await open();
    await click("not-in-list");
    expect(within(screen.getByTestId("brand-tiles")).getAllByRole("button").map(({ textContent }) => textContent)).toEqual([
      "ESPHome, Tasmota",
      "Govee",
      "Nanoleaf",
      "Philips Hue",
      "setup:brands.usb",
      "Skydimo",
      "WiZ",
      "WLED",
    ]);
    await click("add-light-back");
    expect(step()).toBe("list");
  });

  it("is lit by itself once it comes, and by a press where it was there already", async () => {
    await open(GOVEE);
    await openBrand("govee");
    expect(screen.getByTestId("step-says")).toHaveTextContent("setup:wish.lanControl");
    await wait(5_000);
    expect(api.addLight).not.toHaveBeenCalled();
    expect(screen.getAllByTestId("found-row")).toHaveLength(1);
    found(GOVEE, { ...GOVEE, foundId: "govee:2", address: "10.0.0.9" });
    await wait(2_000);
    expect(api.addLight).toHaveBeenCalledExactlyOnceWith("govee:2", undefined, { brand: "govee" });
    expect(onDone).toHaveBeenCalledExactlyOnceWith("new", false);
    expect(step()).toBe("list");
  });

  it("is lit by itself only under the eyes of whoever waits for it", async () => {
    const view = await open();
    await openBrand("govee");
    found(GOVEE);
    view.rerender(<Page isActive={false} />);
    await wait(5_000);
    expect(api.addLight).not.toHaveBeenCalled();
    view.rerender(<Page />);
    await wait(2_000);
    expect(api.addLight).toHaveBeenCalledOnce();
  });

  it("leaves the choice to the user where two came at once", async () => {
    await open();
    await openBrand("govee");
    found(GOVEE, { ...GOVEE, foundId: "govee:2", address: "10.0.0.9" });
    await wait(5_000);
    expect(api.addLight).not.toHaveBeenCalled();
    expect(screen.getAllByTestId("found-row")).toHaveLength(2);
    expect(screen.getByRole("heading", { name: "setup:brands.which(Govee)" })).toBeInTheDocument();
    expect(screen.queryByTestId("step-says")).toBeNull();
  });

  it("says after a minute what may be wrong, and looks on", async () => {
    await open();
    await openBrand("govee");
    await wait(61_000);
    expect(screen.getByTestId("step")).toHaveAttribute("data-look", "over");
    expect(screen.getByTestId("step")).toHaveTextContent("setup:wish.settingLate");
    found(GOVEE);
    expect(screen.getByTestId("step")).toHaveAttribute("data-look", "done");
  });

  it("asks which kit is on a cable that several share", async () => {
    await open(KIT);
    api.addLight.mockResolvedValueOnce({ ...says("LIGHT_NEEDS_SETTING", "brand"), lightId: null, reason: null });
    await pressRow("usb:COM9");
    expect(within(screen.getByTestId("brand-tiles")).getAllByRole("button")).toHaveLength(2);
    await click("brand-skydimo");
    expect(api.addLight).toHaveBeenLastCalledWith("usb:COM9", undefined, { brand: "skydimo" });
    expect(onDone).toHaveBeenCalledOnce();
  });

  it("goes back to the row, which says why, where the kit that was picked did not open", async () => {
    await open(KIT);
    api.addLight.mockResolvedValueOnce({ ...says("LIGHT_NEEDS_SETTING", "brand"), lightId: null, reason: null });
    api.addLight.mockResolvedValueOnce({ ...says("LIGHT_NOT_OPENED"), lightId: null, reason: "portInUse" });
    await pressRow("usb:COM9");
    await click("brand-skydimo");
    expect(step()).toBe("list");
    expect(screen.getByTestId("found-row")).toHaveTextContent("lights:state.openFailed");
  });
});

it("shows what to allow where a light lets nobody in, and lights it on the next try", async () => {
  const lamp = foundWled("10.0.0.5", { foundId: "wiz:1", brands: ["wiz"], deviceName: null });
  await open(lamp);
  api.addLight.mockResolvedValueOnce({ ...says("LIGHT_NOT_OPENED"), lightId: null, reason: "allowLocalControl" });
  await pressRow("wiz:1");
  expect(screen.getByTestId("step")).toHaveTextContent("setup:wish.inWiz");
  await wait(1_000);
  await click("permit-try");
  expect(onDone).toHaveBeenCalledExactlyOnceWith("new", false);
});

it("leads to Windows' own page where the firewall keeps a light out, and lights it on the next try", async () => {
  await open(GOVEE);
  api.addLight.mockResolvedValueOnce({ ...says("LIGHT_NOT_OPENED"), lightId: null, reason: "allowInFirewall" });
  await pressRow("govee:1");
  expect(screen.getByTestId("step")).toHaveTextContent("setup:wish.firewall");
  expect(screen.queryByTestId("step-or")).toBeNull();
  // Whether the page came nobody can tell, so the way by hand stands there after any press.
  for (const code of ["FIREWALL_SETTINGS_OPENED", "FIREWALL_SETTINGS_FAILED"] as const) {
    api.openFirewallSettings.mockResolvedValueOnce(says(code));
    await click("permit-open");
    expect(api.openFirewallSettings).toHaveBeenLastCalledWith();
    expect(screen.getByTestId("step")).toHaveTextContent("setup:wish.inFirewall");
    expect(screen.getByTestId("step-or")).toHaveTextContent("setup:wish.findFirewall");
  }
  await wait(1_000);
  await click("permit-try");
  expect(onDone).toHaveBeenCalledExactlyOnceWith("new", false);
});

describe("a light with a button", () => {
  let press: (code: PairLightStatusCode, details?: string) => Promise<void>;
  beforeEach(() => {
    api.pairLight.mockImplementation(
      () => new Promise((resolve) => (press = async (code, details) => act(async () => resolve(says(code, details ?? null))))),
    );
  });

  it("is lit once its button was held, with no press in the window", async () => {
    await open(PANELS);
    await pressRow("nanoleaf:1");
    expect(api.pairLight).toHaveBeenCalledExactlyOnceWith({ foundId: "nanoleaf:1" });
    expect(api.addLight).not.toHaveBeenCalled();
    await press("LIGHT_PAIRED");
    expect(api.addLight).toHaveBeenCalledExactlyOnceWith("nanoleaf:1");
    expect(onDone).toHaveBeenCalledExactlyOnceWith("new", false);
    expect(api.stopPairing).not.toHaveBeenCalled();
  });

  it("goes back to the list where the button was held and the light wants it again", async () => {
    await open(PANELS);
    await pressRow("nanoleaf:1");
    api.addLight.mockResolvedValueOnce({ ...says("LIGHT_NOT_OPENED"), lightId: null, reason: "needsPairing" });
    await press("LIGHT_PAIRED");
    expect(step()).toBe("list");
  });

  it("goes back to the list where another light is being added as its button is held", async () => {
    // What `useLightAdding` answers a second press with.
    const adding = { busy: null, problems: {}, add: async () => null, move: async () => null, addAt: async () => null, done: () => {}, forgetProblem: () => {}, stayHere: () => {} };
    there = { found: [], lights: [] };
    found(PANELS);
    render(<Page adding={adding} />);
    await act(async () => {});
    await pressRow("nanoleaf:1");
    await press("LIGHT_PAIRED");
    expect(step()).toBe("list");
  });

  it("is waited for only while its page is looked at", async () => {
    const view = await open(PANELS);
    await pressRow("nanoleaf:1");
    view.rerender(<Page isActive={false} />);
    expect(api.stopPairing).toHaveBeenCalledOnce();
    view.rerender(<Page />);
    expect(api.pairLight).toHaveBeenCalledTimes(2);
  });

  it("tries again after the minute, says where it has no button, and is let go of with the page", async () => {
    const view = await open(PANELS);
    await pressRow("nanoleaf:1");
    await press("LIGHT_BUTTON_NOT_SEEN", "allowLocalControl");
    expect(screen.getByTestId("step")).toHaveTextContent("hue:state.pairingTimedOut");
    expect(screen.getByTestId("step")).toHaveTextContent("setup:pair.byApp");
    await click("pair-again");
    expect(api.pairLight).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("step")).toHaveAttribute("data-look", "waits");
    view.unmount();
    expect(api.stopPairing).toHaveBeenCalledOnce();
  });
});

describe("a light that never answers", () => {
  const BOX = foundWled("10.0.0.9", { foundId: "ddp:1", brands: ["ddp"], deviceName: null });
  const type = (field: string, value: string) => fireEvent.change(screen.getByTestId(`details-${field}`), { target: { value } });
  beforeEach(() => {
    api.findLightAt.mockImplementation(async () => {
      there = { ...there, found: [BOX] };
      return { ...says("LIGHT_FOUND"), foundId: "ddp:1" };
    });
  });

  it("asks nobody before its address and its number are ones", async () => {
    await open();
    await openBrand("ddp");
    type("address", "10.0.0.9");
    type("zones", "0");
    await click("details-submit");
    expect(screen.getByTestId("step-says")).toHaveTextContent("setup:details.number");
    expect(screen.getByTestId("details-zones")).toHaveAttribute("aria-invalid", "true");
    expect(api.findLightAt).not.toHaveBeenCalled();
  });

  it("is shown to the user, who says whether it lit up: a No takes it out and keeps what was typed", async () => {
    await open();
    await openBrand("ddp");
    type("address", "10.0.0.9");
    type("zones", "60");
    await click("details-submit");
    expect(api.findLightAt).toHaveBeenCalledExactlyOnceWith("ddp", "10.0.0.9", { zones: 60, variant: "drgb" });
    expect(api.blinkLight).toHaveBeenCalledExactlyOnceWith("new");
    expect(onDone).not.toHaveBeenCalled();
    await click("seen-no");
    expect(api.forgetLight).toHaveBeenCalledExactlyOnceWith("new");
    expect(screen.getByTestId("step-says")).toHaveTextContent("setup:details.dark");
    expect(screen.getByTestId("details-zones")).toHaveValue("60");

    await click("firmware-tasmota");
    await wait(1_000);
    await click("details-submit");
    expect(api.findLightAt).toHaveBeenLastCalledWith("ddp", "10.0.0.9", { zones: 60, variant: "tasmota" });
    await click("seen-yes");
    expect(onDone).toHaveBeenCalledExactlyOnceWith("new");
    expect(api.forgetLight).toHaveBeenCalledOnce();
  });
});

describe("a kit that never answers", () => {
  const BARE = foundUsb("COM9", { foundId: "usb:COM9", brands: ["skydimo"], needs: "zones" });
  const dark = async () => {
    api.addLight.mockImplementation(async () => {
      there = { ...there, lights: [brandRow("ready", { id: "new", brand: "skydimo", on: true, device: device(false) })] };
      return { ...says("LIGHT_ADDED"), lightId: "new", reason: null };
    });
    await open(BARE);
    await pressRow("usb:COM9");
    fireEvent.change(screen.getByTestId("details-zones"), { target: { value: "48" } });
    await click("details-submit");
  };

  it("keeps its count through a No, and asks for that alone", async () => {
    await dark();
    await click("seen-no");
    expect(screen.getByTestId("details-zones")).toHaveValue("48");
    expect(screen.queryByTestId("details-address")).toBeNull();
    expect(screen.getByTestId("step")).toHaveTextContent("setup:details.checkCount");
    await wait(1_000);
    await click("details-submit");
    expect(api.addLight).toHaveBeenLastCalledWith("usb:COM9", undefined, { brand: "skydimo", settings: { zones: 48 } });
  });

  it("says so where a No could not be saved, and asks on", async () => {
    await dark();
    api.forgetLight.mockResolvedValueOnce(says("LIGHT_NOT_SAVED"));
    await click("seen-no");
    expect(step()).toBe("seen");
    expect(screen.getByTestId("step")).toHaveTextContent("device:strip.forgetLightFailed");
    await click("seen-no");
    expect(step()).toBe("details");
  });
});

describe("another device for a light", () => {
  const OLD = brandRow("unreachable", { id: "kit", brand: "skydimo", on: true, address: "COM3", device: device(true) });
  const NEW = foundUsb("COM9", { foundId: "usb:COM9", brands: ["skydimo"], needs: "zones" });
  const change = async (light: LightRow, ...lights: FoundLight[]) => {
    there = { found: [], lights: [light] };
    found(...lights);
    render(<Page into={light.id} />);
    await act(async () => {});
  };

  it("is given without asking for a count, which Rust takes from the light", async () => {
    api.replaceLight.mockImplementation(async () => ({ ...says("LIGHT_REPLACED"), lightId: "kit", reason: null }));
    await change(OLD, NEW);
    await pressRow("usb:COM9");
    expect(api.replaceLight).toHaveBeenCalledExactlyOnceWith("kit", "usb:COM9");
    expect(step()).toBe("list");
  });

  it("asks where the light has none either, and saves that before the next try", async () => {
    api.replaceLight.mockResolvedValueOnce({ ...says("LIGHT_NEEDS_SETTING", "zones"), lightId: null, reason: null });
    api.replaceLight.mockImplementation(async () => ({ ...says("LIGHT_REPLACED"), lightId: "kit", reason: null }));
    api.updateLight.mockImplementation(async () => says("LIGHT_UPDATED"));
    await change(OLD, NEW);
    await pressRow("usb:COM9");
    fireEvent.change(screen.getByTestId("details-zones"), { target: { value: "48" } });
    await wait(1_000);
    await click("details-submit");
    expect(api.updateLight).toHaveBeenCalledExactlyOnceWith("kit", { settings: { zones: 48 } });
    expect(api.replaceLight).toHaveBeenCalledTimes(2);
  });

  it("offers no brand that could not take its place, and no address to a light that has none", async () => {
    await change({ ...OLD, brand: "govee" });
    await click("not-in-list");
    expect(step()).toBe("notInList");
    cleanup();
    await change(OLD);
    expect(screen.queryByTestId("not-in-list")).toBeNull();
  });
});

describe("a device with several lights", () => {
  const RIG = foundWled("", { foundId: "openrgb:1", brands: ["openrgb"], deviceName: null });
  const part = (at: number, name: string, patch: Partial<FoundLight> = {}) => foundWled("", { ...RIG, foundId: `openrgb:1#${at}`, deviceName: name, part: at, ...patch });
  const PARTS = [part(0, "RAM"), part(1, "RAM"), part(2, "Keyboard")];

  beforeEach(() => {
    api.addLight.mockImplementation(async (foundId) => {
      if (foundId === RIG.foundId) {
        there = { ...there, found: PARTS };
        return { ...says("LIGHT_HAS_PARTS"), lightId: null, reason: null };
      }
      if (foundId === "openrgb:1#1") return { ...says("LIGHT_NOT_OPENED"), lightId: null, reason: "noAnswer" };
      const id = `light-${foundId.slice(-1)}`;
      there = {
        found: there.found.map((each) => (each.foundId === foundId ? { ...each, lightId: id } : each)),
        lights: [...there.lights, brandRow("lit", { id, name: id, brand: "openrgb", on: true, device: device(true) })],
      };
      return { ...says("LIGHT_ADDED"), lightId: id, reason: null };
    });
  });

  it("asks once which of them, all of them meant, and lights those one after another", async () => {
    await open(RIG);
    await pressRow("openrgb:1");
    await wait(1_000);
    expect(step()).toBe("parts");
    expect(screen.getAllByRole("switch").map((each) => each.getAttribute("aria-label"))).toEqual(["RAM 1", "RAM 2", "Keyboard"]);
    fireEvent.click(screen.getByRole("switch", { name: "RAM 2" }));
    await click("parts-light");
    expect(api.addLight.mock.calls.slice(1)).toEqual([["openrgb:1#0"], ["openrgb:1#2"]]);
    expect(step()).toBe("list");
    // The one that was left out can still be lit.
    expect(screen.getAllByTestId("found-row").map(({ dataset }) => dataset.row)).toEqual(["openrgb:1#1"]);
    expect(screen.getAllByTestId("lit-row").map(({ dataset }) => dataset.light)).toEqual(["light-0", "light-2"]);
  });

  it("blinks the one of two that are called the same, and says what each is", async () => {
    PARTS[0] = part(0, "RAM", { partKind: "memory", deviceZones: 8 });
    await open(RIG);
    await pressRow("openrgb:1");
    await wait(1_000);
    const rows = screen.getAllByTestId("light-part");
    expect(rows[0]).toHaveTextContent("setup:parts.kind.memory · ");
    // The keyboard is the only one of its name.
    expect(screen.getAllByTestId("part-blink")).toHaveLength(2);
    let ends = (_code: "LIGHT_BLINKED" | "LIGHT_NOT_REACHED") => {};
    api.blinkFound.mockImplementation(() => new Promise((resolve) => (ends = (code) => resolve(says(code)))));
    const bulb = within(rows[1]!).getByTestId("part-blink");
    fireEvent.click(bulb);
    fireEvent.click(bulb);
    expect(api.blinkFound).toHaveBeenCalledExactlyOnceWith("openrgb:1#1");
    expect(rows[1]).toHaveTextContent("device:strip.action.flashing");
    await act(async () => ends("LIGHT_NOT_REACHED"));
    expect(rows[1]).toHaveTextContent("device:light.blinkNotSent");
    fireEvent.click(bulb);
    await act(async () => ends("LIGHT_BLINKED"));
    expect(rows[1]).not.toHaveTextContent("device:light.blinkNotSent");
  });

  it("stays on the one that did not open, and says why", async () => {
    await open(RIG);
    await pressRow("openrgb:1");
    await wait(1_000);
    await click("parts-light");
    expect(step()).toBe("parts");
    expect(screen.getAllByTestId("light-part")).toHaveLength(1);
    expect(screen.getByTestId("light-part")).toHaveTextContent("lights:state.unreachable");
  });

  it("wants the number of LEDs of a part that is meant and does not know it", async () => {
    PARTS[2] = part(2, "Header", { needs: "zones" });
    await open(RIG);
    await pressRow("openrgb:1");
    await wait(1_000);
    fireEvent.click(screen.getByRole("switch", { name: "RAM 2" }));
    await click("parts-light");
    expect(api.addLight).toHaveBeenCalledOnce();
    expect(screen.getByTestId("part-count")).toBeInvalid();
    fireEvent.change(screen.getByTestId("part-count"), { target: { value: "60" } });
    await click("parts-light");
    expect(api.addLight.mock.calls.slice(1)).toEqual([["openrgb:1#0"], ["openrgb:1#2", undefined, { settings: { zones: 60 } }]]);
  });
});

describe("a light that was just added", () => {
  beforeEach(() => {
    api.addLight.mockImplementation(async () => {
      there = { found: [{ ...GOVEE, lightId: "new" }, PANELS], lights: [brandRow("lit", { id: "new", on: true, device: device(true) })] };
      return { ...says("LIGHT_ADDED"), lightId: "new", reason: null };
    });
  });

  it("stays in the list, with the way to its place, while the next is added", async () => {
    const onShowPlace = vi.fn<() => void>();
    there = { found: [], lights: [] };
    found(GOVEE, PANELS);
    render(<Page onShowPlace={onShowPlace} />);
    await act(async () => {});
    screen.getAllByTestId("found-press")[0]!.focus();
    await pressRow("govee:1");
    // In place of the button that was pressed.
    expect(screen.getByTestId("lit-show-place")).toHaveFocus();
    expect(screen.getByTestId("lit-row")).toHaveTextContent("setup:added.oneColour");
    expect(screen.getAllByTestId("found-row").length).toBeGreaterThan(0);
    await click("lit-show-place");
    expect(onShowPlace).toHaveBeenCalledOnce();
    // Forgotten elsewhere, it is no row here.
    there = { ...there, lights: [] };
    act(() => void lightsStore.ingest(now()));
    expect(screen.queryByTestId("lit-row")).toBeNull();
  });

  it("holds the first start until the user is done with the list", async () => {
    const onInHand = vi.fn<(inHand: boolean) => void>();
    there = { found: [], lights: [] };
    found(GOVEE);
    render(<Page isStart onInHand={onInHand} />);
    await act(async () => {});
    expect(screen.queryByTestId("add-light-done")).toBeNull();
    await pressRow("govee:1");
    expect(onInHand).toHaveBeenLastCalledWith(true);
    expect(screen.getByTestId("add-light-done")).toBeInTheDocument();
  });
});
