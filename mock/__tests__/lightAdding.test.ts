import { beforeEach, describe, expect, it, vi } from "vitest";

import type { UsbBoard } from "../../src/shared/contracts/device";
import {
  LIGHTS_COMMANDS,
  type AddLightStatusCode,
  type FindLightResult,
  type LightBrand,
  type LightDeviceResult,
  type LightsSnapshot,
  type ReplaceLightStatusCode,
} from "../../src/shared/contracts/lights";
import { lightsHandlers } from "../handlers/lights";
import { lightRows, lightsSnapshot } from "../lights";
import { SCENARIOS, type ScenarioId } from "../scenarios";
import { getWorld, mutate, setWorld } from "../state";

const open = (scenario: ScenarioId) => setWorld(SCENARIOS[scenario].build());
const says = () => lightRows().map(({ id, state }) => `${id}: ${state}`);
const found = () => lightsSnapshot().found.map(({ foundId }) => foundId);

const start = (): LightsSnapshot => lightsHandlers[LIGHTS_COMMANDS.START_LIGHT_SEARCH]();
const stop = (): LightsSnapshot => lightsHandlers[LIGHTS_COMMANDS.STOP_LIGHT_SEARCH]();
const findAt = (address: string): FindLightResult => lightsHandlers[LIGHTS_COMMANDS.FIND_LIGHT_AT]({ brand: "wled", address });
const add = (foundId: string, allowBoard?: UsbBoard): LightDeviceResult<AddLightStatusCode> =>
  lightsHandlers[LIGHTS_COMMANDS.ADD_LIGHT]({ foundId, allowBoard });
const replace = (id: string, foundId: string): LightDeviceResult<ReplaceLightStatusCode> =>
  lightsHandlers[LIGHTS_COMMANDS.REPLACE_LIGHT]({ id, foundId });

/** The first round of a search, over. */
const firstRound = () => vi.runAllTimers();

describe("adding a light in the mock", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    return () => vi.useRealTimers();
  });

  it("lists what is plugged in at once, and the network once a search has run", () => {
    open("second-strip-found");
    expect(found()).toEqual(["usb:COM10", "usb:COM11"]);
    expect(lightsSnapshot().found.map(({ lightId }) => lightId)).toEqual(["desk", null]);
    expect(start().search).toBe("searching");
    firstRound();
    expect(lightsSnapshot().search).toBe("listening");
    expect(found()).toEqual(["usb:COM10", "usb:COM11", "wled:192.168.1.42", "wled:192.168.1.57"]);
    expect(start().search).toBe("listening");
    expect(stop()).toMatchObject({ search: "idle", found: [{ foundId: "usb:COM10" }, { foundId: "usb:COM11" }] });
  });

  it("ends a search with nothing, or without one", () => {
    open("nothing-found");
    start();
    firstRound();
    expect(lightsSnapshot().search).toBe("listening");
    expect(lightsSnapshot().found.filter(({ lightId }) => lightId === null)).toEqual([]);
    for (const searchComesTo of ["unsupported", "failed"] as const) {
      stop();
      mutate((w) => {
        w.searchComesTo = searchComesTo;
      });
      start();
      firstRound();
      expect(lightsSnapshot().search).toBe(searchComesTo);
    }
  });

  it("drops the answer of a search whose world is gone", () => {
    open("second-strip-found");
    start();
    open("nothing-found");
    firstRound();
    expect(lightsSnapshot().search).toBe("idle");
  });

  it("adds a second and a third strip beside the first, each lit at once", () => {
    open("second-strip-found");
    expect(add("usb:COM11")).toMatchObject({ status: { code: "LIGHT_ADDED" }, lightId: "strip-2", reason: null });
    expect(says()).toEqual(["desk: lit", "strip-2: lit"]);
    expect(lightRows()[1]).toMatchObject({ on: true, address: "COM11", reason: "setZoneCount" });
    expect(add("usb:COM11")).toMatchObject({ status: { code: "LIGHT_ALREADY_ADDED" }, lightId: "strip-2" });

    open("three-strips");
    expect(says()).toEqual(["desk: lit", "shelf: lit", "bed: lit"]);
  });

  it("makes no strip of a light of another brand", () => {
    open("second-strip-found");
    const as = (brand: LightBrand) => lightsHandlers[LIGHTS_COMMANDS.ADD_LIGHT]({ foundId: "usb:COM11", brand });
    expect(as("skydimo")).toMatchObject({ status: { code: "LIGHT_NEEDS_SETTING", details: "brand" }, lightId: null });
    expect(says()).toEqual(["desk: lit"]);
    expect(as("adalight").status.code).toBe("LIGHT_ADDED");
    expect(lightRows()[1]).toMatchObject({ brand: "adalight" });
  });

  it("adds a WLED device beside the strips, which stay on", () => {
    open("second-strip-found");
    const { foundId } = findAt("192.168.1.57");
    expect(add(foundId!)).toMatchObject({ status: { code: "LIGHT_ADDED" }, lightId: "strip-2" });
    expect(lightRows().map(({ id, brand, on }) => [id, brand, on])).toEqual([
      ["desk", "lumasync", true],
      ["strip-2", "wled", true],
    ]);
    expect(getWorld().serial.connectedPort).toBe("COM10");
  });

  it("opens a board nobody knows for the strip the user said it is, until that is forgotten", () => {
    open("usb-unsupported-only");
    const port = "/dev/cu.usbmodem1101";
    const board = { vid: 0x303a, pid: 0x4001, serialNumber: "7C:DF:A1:00:11:22" };
    const opened = () => lightsSnapshot().found.some(({ address }) => address === port);
    const tried = (allowBoard?: UsbBoard) => add(`usb:${port}`, allowBoard);
    expect(tried().status.code).toBe("LIGHT_GONE");
    expect(tried({ ...board, serialNumber: "another" }).status.code).toBe("LIGHT_GONE");
    expect(opened()).toBe(false);
    expect(tried(board)).toMatchObject({ status: { code: "LIGHT_ADDED" }, lightId: "strip-1" });
    expect(opened()).toBe(true);
    lightsHandlers[LIGHTS_COMMANDS.FORGET_LIGHT]({ id: "strip-1" });
    expect(opened()).toBe(false);
  });

  it("says what is at an address", () => {
    open("furnished");
    expect(findAt("shelf")).toMatchObject({ status: { code: "LIGHT_ADDRESS_INVALID" }, foundId: null });
    expect(findAt("192.168.1.9").status.code).toBe("LIGHT_NO_ANSWER");
    expect(findAt("192.168.1.180").status.code).toBe("LIGHT_OTHER_DEVICE");
    expect(findAt("192.168.1.42")).toMatchObject({ status: { code: "LIGHT_FOUND" }, foundId: "wled:192.168.1.42" });
    expect(lightsSnapshot().found[1]).toMatchObject({ address: "192.168.1.42", lightId: "strip-2" });
  });

  it("refuses a busy port, one it may not open and one that is gone, and saves nothing", () => {
    open("port-busy");
    const before = getWorld().shellState;
    expect(add("usb:COM11")).toMatchObject({ status: { code: "LIGHT_NOT_OPENED", details: "CONNECT_IO_ERROR" }, reason: "portInUse" });
    expect(add("usb:COM12")).toMatchObject({ status: { code: "LIGHT_NOT_OPENED" }, reason: "permissionDenied", lightId: null });
    expect(add("usb:COM13").status.code).toBe("LIGHT_GONE");
    mutate((w) => {
      w.forcedCodes = { [LIGHTS_COMMANDS.ADD_LIGHT]: "LIGHT_LIMIT_REACHED" };
      for (const port of w.serial.ports) port.connectOutcome = "OK";
    });
    add("usb:COM11");
    expect(getWorld().shellState).toEqual(before);
  });

  it("asks whether it is the strip that is missing, and moves that one over whole", () => {
    open("same-strip-asked");
    expect(says()).toEqual(["desk: lit", "shelf: unplugged"]);
    expect(lightsSnapshot().found[1]).toMatchObject({ address: "COM12", lightId: null, maybeLightId: "shelf" });
    const layout = lightRows()[1]!.layout;
    expect(replace("shelf", "usb:COM12")).toMatchObject({ status: { code: "LIGHT_REPLACED" }, lightId: "shelf" });
    expect(lightRows()[1]).toMatchObject({ id: "shelf", name: "Shelf", address: "COM12", state: "lit", layout });
    expect(lightsSnapshot().found.map(({ maybeLightId }) => maybeLightId)).toEqual([null, null]);
  });

  it("gives a light without a device one, switched on, and leaves one that is off as it is", () => {
    open("twelve-lights");
    mutate((w) => {
      w.serial.ports.push({ ...w.serial.ports[0]!, name: "COM20", firmwareProfile: null }, { ...w.serial.ports[0]!, name: "COM21" });
    });
    expect(replace("wall", "usb:COM20").status.code).toBe("LIGHT_REPLACED");
    expect(lightRows().find(({ id }) => id === "wall")).toMatchObject({ on: true, brand: "adalight", address: "COM20" });
    replace("bed", "usb:COM21");
    expect(lightRows().find(({ id }) => id === "bed")).toMatchObject({ on: false, state: "off", address: "COM21" });
    expect(replace("hue", "usb:COM21").status.code).toBe("LIGHT_UNSUPPORTED");
    expect(replace("attic", "usb:COM21").status.code).toBe("LIGHT_NOT_FOUND");
  });
});
