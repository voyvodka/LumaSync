import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LIGHTS_COMMANDS, type LightChange, type LightSettings, type LightsSnapshot } from "../../src/shared/contracts/lights";
import { LIGHTING_ORIGIN, LIGHTING_RUNTIME_COMMANDS } from "../../src/shared/contracts/lightingRuntime";
import { lightingRuntimeHandlers } from "../handlers/lighting";
import { lightsHandlers } from "../handlers/lights";
import { LAYOUT } from "../../src/test/lights";
import { lightRows, lightsSnapshot } from "../lights";
import { SCENARIOS, type ScenarioId } from "../scenarios";
import { getWorld, setWorld } from "../state";

const open = (scenario: ScenarioId) => setWorld(SCENARIOS[scenario].build());
const search = (): LightsSnapshot => {
  lightsHandlers[LIGHTS_COMMANDS.START_LIGHT_SEARCH]();
  vi.advanceTimersByTime(2_000);
  return lightsSnapshot();
};
const found = (foundId: string) => lightsSnapshot().found.find((each) => each.foundId === foundId);
const add = (foundId: string, settings?: LightSettings) => lightsHandlers[LIGHTS_COMMANDS.ADD_LIGHT]({ foundId, settings });
const row = (id: string) => lightRows().find((light) => light.id === id)!;
const update = (id: string, change: LightChange) => lightsHandlers[LIGHTS_COMMANDS.UPDATE_LIGHT]({ id, change }).status;
const saved = () => JSON.stringify((getWorld().shellState as { lights?: unknown }).lights);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the lights of other brands in the mock", () => {
  it("offers none in the world of the shipped build", () => {
    open("second-strip-found");
    search();
    expect(lightsSnapshot().offered).toEqual(["lumasync", "adalight", "wled", "hue"]);
    expect(lightsSnapshot().found.every(({ needs, part }) => needs === null && part === null)).toBe(true);
  });

  it("finds them while somebody looks, and adds one that is switched on and lit", () => {
    open("brands-found");
    expect(found("govee:192.168.1.60")).toBeUndefined();
    search();
    const { lightId, status } = add("govee:192.168.1.60");
    expect(status.code).toBe("LIGHT_ADDED");
    expect(row(lightId!)).toMatchObject({ brand: "govee", on: true, deviceName: "TV Backlight", deviceZones: 15, afterOff: "turnOff" });
    expect(row(lightId!).device).toMatchObject({ model: "H6168", shape: "chain", counts: [10, 15], confirmed: true });
    expect(found("govee:192.168.1.60")?.lightId).toBe(lightId);
    expect(add("govee:192.168.1.60").status.code).toBe("LIGHT_ALREADY_ADDED");
  });

  it("asks for what a light cannot say", () => {
    open("brands-found");
    const findAt = (settings?: LightSettings) => lightsHandlers[LIGHTS_COMMANDS.FIND_LIGHT_AT]({ address: "192.168.1.66", brand: "ddp", settings });
    expect(findAt().status).toMatchObject({ code: "LIGHT_NEEDS_SETTING", details: "zones" });
    expect(findAt({ zones: 90 })).toMatchObject({ status: { code: "LIGHT_FOUND" }, foundId: "ddp:192.168.1.66" });
    search();
    expect(found("usb:COM22")?.needs).toBe("zones");
    expect(add("usb:COM22").status).toMatchObject({ code: "LIGHT_NEEDS_SETTING", details: "zones" });
    const { lightId } = add("usb:COM22", { zones: 40 });
    expect(row(lightId!)).toMatchObject({ deviceZones: 40, device: { settings: { zones: 40 }, countFrom: "user", confirmed: false } });
  });

  it("lists the headers of a board in its place", () => {
    open("brands-found");
    search();
    expect(add("asus:hid").status.code).toBe("LIGHT_HAS_PARTS");
    expect(found("asus:hid")).toBeUndefined();
    expect(found("asus:hid#1")).toMatchObject({ deviceName: "Header 2", part: 1, needs: "zones" });
    const { lightId } = add("asus:hid#1", { zones: 30 });
    expect([found("asus:hid#0")?.lightId, found("asus:hid#1")?.lightId]).toEqual([null, lightId]);
  });

  it("waits for the button, and only one light at a time", async () => {
    open("brands-found");
    search();
    const shapes = "nanoleaf:192.168.1.61";
    expect(found(shapes)?.needs).toBe("pairing");
    expect(add(shapes)).toMatchObject({ status: { code: "LIGHT_NOT_OPENED" }, reason: "needsPairing" });
    const pair = async (of: { foundId: string } | { id: string }) => (await lightsHandlers[LIGHTS_COMMANDS.PAIR_LIGHT](of)).status;
    const [first, second] = [pair({ foundId: "nanoleaf:192.168.1.62" }), pair({ foundId: shapes })];
    expect((await first).code).toBe("LIGHT_PAIR_STOPPED");
    vi.advanceTimersByTime(5_000);
    expect((await second).code).toBe("LIGHT_PAIRED");
    expect(found(shapes)?.needs).toBeNull();
    expect(add(shapes).status.code).toBe("LIGHT_ADDED");

    const never = pair({ foundId: "nanoleaf:192.168.1.62" });
    vi.advanceTimersByTime(20_000);
    expect(await never).toMatchObject({ code: "LIGHT_BUTTON_NOT_SEEN", details: "pressButton" });
    const left = pair({ foundId: "nanoleaf:192.168.1.62" });
    lightsHandlers[LIGHTS_COMMANDS.STOP_LIGHT_SEARCH]();
    expect((await left).code).toBe("LIGHT_PAIR_STOPPED");
    expect((await pair({ id: "desk" })).code).toBe("LIGHT_UNSUPPORTED");
  });

  it("places a light once, and takes what its brand names alone", () => {
    open("brands-added");
    expect(update("bars", { sides: [{ side: "left" }, { side: "right", turned: true }] }).code).toBe("LIGHT_UPDATED");
    expect(update("bars", { layout: LAYOUT }).code).toBe("LIGHT_UPDATED");
    expect(row("bars")).toMatchObject({ layout: LAYOUT, device: { sides: null } });
    expect(update("bars", { sides: [] }).code).toBe("LIGHT_UPDATED");
    expect(row("bars").layout).toEqual(LAYOUT);
    expect(update("lamp", { sides: [{ side: "left" }, { side: "top" }] })).toMatchObject({ code: "LIGHT_INVALID", details: "sides" });
    expect(update("bars", { hardware: { colorOrder: "grb" } })).toMatchObject({ code: "LIGHT_INVALID", details: "hardware.colorOrder" });
    expect(update("bars", { settings: { zones: 10, blend: false } }).code).toBe("LIGHT_UPDATED");
    expect(update("bars", { settings: { blend: null }, afterOff: "restore", name: " Shelf " }).code).toBe("LIGHT_UPDATED");
    expect(row("bars")).toMatchObject({ name: "Shelf", deviceZones: 10, afterOff: "restore", device: { settings: { zones: 10 } } });
    expect(saved()).not.toContain("null");
  });

  it("switches, moves, reports and forgets one", () => {
    open("brands-added");
    const lights = { lamp: true, bars: false };
    lightingRuntimeHandlers[LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS]({ request: { origin: LIGHTING_ORIGIN.USER, lights } });
    expect([row("lamp").on, row("bars").state, row("desk").state]).toEqual([true, "off", "lit"]);
    const replace = (id: string, foundId: string) => lightsHandlers[LIGHTS_COMMANDS.REPLACE_LIGHT]({ id, foundId }).status.code;
    search();
    expect(replace("lamp", "yeelight:192.168.1.65")).toBe("LIGHT_UNSUPPORTED");
    expect(replace("desk", "govee:192.168.1.60")).toBe("LIGHT_UNSUPPORTED");
    const report = lightsHandlers[LIGHTS_COMMANDS.REPORT_LIGHT]({ id: "bars", seen: "dark" });
    expect(report.status.code).toBe("LIGHT_REPORTED");
    for (const own of ["192.168.1.60", "TV"]) expect(report.text).not.toContain(own);
    expect(lightsHandlers[LIGHTS_COMMANDS.REPORT_LIGHT]({ id: "desk", seen: "dark" })).toMatchObject({ status: { code: "LIGHT_NOT_FOUND" }, text: null });
    expect(lightsHandlers[LIGHTS_COMMANDS.FORGET_LIGHT]({ id: "bars" }).status.code).toBe("LIGHT_FORGOTTEN");
    expect(found("govee:192.168.1.60")?.lightId).toBeNull();
  });

  it("says of every brand what it takes to add one", () => {
    open("brands-found");
    const brands = lightsHandlers[LIGHTS_COMMANDS.GET_LIGHT_BRANDS]();
    const ways = (way: string) => brands.filter((each) => each.way === way).map(({ brand }) => brand);
    expect(ways("button")).toEqual(["hue", "nanoleaf"]);
    expect(ways("address")).toEqual(["artnet", "ddp", "sacn"]);
    expect(brands.find(({ brand }) => brand === "lifx")).toMatchObject({ offered: false, reachable: true });
  });
});
