/**
 * The point of these helpers is that they publish, not that they mutate.
 * A version that only edited the world would pass any test written against
 * `getWorld()` and still leave the app insisting the cable is plugged in —
 * which is exactly the state this module was written to fix. So every case
 * here reads what was announced.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { emitted } = vi.hoisted(() => ({ emitted: [] as Array<{ event: string; payload: unknown }> }));
vi.mock("../events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../events")>()),
  emitMockEvent: async (event: string, payload?: unknown) => {
    emitted.push({ event, payload });
  },
}));

import { DEVICE_EVENTS, type LocalOutputsSnapshot, type SerialPortsChangedEvent } from "../../src/shared/contracts/device";
import {
  DISPLAY_COMMANDS,
  DISPLAY_EVENTS,
  type ChooseCaptureDisplayResult,
  type DisplaySnapshot,
} from "../../src/shared/contracts/display";
import {
  LIGHTING_EVENTS,
  LIGHTING_RUNTIME_COMMANDS,
  type LightingRuntimeSnapshot,
} from "../../src/shared/contracts/lightingRuntime";
import { dispatch } from "../dispatch";
import { followDisplays } from "../displayEvents";
import { installLocalOutputsAnnouncer, localOutputsSnapshot } from "../localOutputs";

import { savedWledSink } from "../../src/features/strips/model/stripSelectors";
import { savedPort } from "../stripLinks";
import type { ShellState } from "../../src/shared/contracts/shell";
import { __resetMockLightingRuntime } from "../handlers/lighting";
import { patchShellStateAsRust } from "../handlers/shell";
import { plugDisplay, rejectSerialPort, setSerialConnected, setWledBound, unplugDisplay } from "../hotplug";
import { SCENARIOS } from "../scenarios";
import { getWorld, setWorld } from "../state";

const PORT = "/dev/cu.usbserial-1420";
const WLED_HOST = "192.168.1.42";


let announcing = false;

const serialEntry = (snapshot: LocalOutputsSnapshot) => snapshot.outputs.find((output) => output.kind === "serial");

beforeEach(() => {
  setWorld(SCENARIOS.furnished.build());
  __resetMockLightingRuntime();
  if (!announcing) {
    installLocalOutputsAnnouncer();
    announcing = true;
  }
  emitted.length = 0;
});

describe("serial hot-plug", () => {
  it("an unplug leaves the strip's entry reading the port gone, as Rust's registry does", () => {
    setSerialConnected(PORT, false);

    expect(getWorld().serial.connectedPort).toBeNull();
    // The app tells an unplug from a release by this code; without the entry it read as a release.
    expect(serialEntry(localOutputsSnapshot())).toMatchObject({
      portName: PORT,
      connected: false,
      status: { code: "PORT_NOT_FOUND" },
    });
  });

  // A reader that sees the port go learns from the registry, already announced, whether the strip went.
  it("announces the registry before the watcher's ports, and what the lighting did last", () => {
    setWledBound(WLED_HOST, false);
    emitted.length = 0;
    setSerialConnected(PORT, false);

    expect(emitted.map((entry) => entry.event)).toEqual([
      DEVICE_EVENTS.LOCAL_OUTPUTS_CHANGED,
      DEVICE_EVENTS.SERIAL_PORTS_CHANGED,
      LIGHTING_EVENTS.RUNTIME_CHANGED,
    ]);
    const ports = emitted[1]?.payload as SerialPortsChangedEvent;
    expect(ports.lost).toEqual([PORT]);
  });

  it("a plug-in connects the port and records it as the saved one", () => {
    setSerialConnected(PORT, false);

    setSerialConnected(PORT, true);

    expect(getWorld().serial.connectedPort).toBe(PORT);
    expect(savedPort(getWorld().shellState as ShellState)).toBe(PORT);
    expect(serialEntry(localOutputsSnapshot())).toMatchObject({ portName: PORT, connected: true });
  });

  it("names the port on an unplug, so a listener keyed to another cable ignores it", () => {
    setSerialConnected("/dev/cu.other", false);

    const ports = emitted.find((entry) => entry.event === DEVICE_EVENTS.SERIAL_PORTS_CHANGED)?.payload;
    expect((ports as SerialPortsChangedEvent).lost).toEqual(["/dev/cu.other"]);
  });

  it("keeps the last successful port across an unplug", () => {
    setSerialConnected(PORT, true);
    setSerialConnected(PORT, false);
    // The launch reconnects the saved strip, so clearing
    // it on unplug would mean the strip is never re-found on the next launch.
    expect(savedPort(getWorld().shellState as ShellState)).toBe(PORT);
  });
});

describe("a strip that comes back while usb is off", () => {
  it("is told of until usb is chosen, and not once it is unplugged", async () => {
    setSerialConnected(PORT, true);
    setWledBound(WLED_HOST, false);
    await dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, { request: { targets: ["hue"], origin: "user" } });
    setSerialConnected(PORT, false);
    const told = async () =>
      ((await dispatch(LIGHTING_RUNTIME_COMMANDS.GET_LIGHTING_RUNTIME)) as LightingRuntimeSnapshot).usbHeldOutReason;

    setSerialConnected(PORT, true);
    expect(await told()).toBe("deselected");
    setSerialConnected(PORT, false);
    expect(await told()).toBeNull();
    setSerialConnected(PORT, true);
    await dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, { request: { targets: ["usb", "hue"], origin: "user" } });
    expect(await told()).toBeNull();
  });
});

describe("a strip and a WLED device both connected", () => {
  // Rust drives the earliest connected output; a connect never moves it.
  it("drives the one connected first", () => {
    setWledBound(WLED_HOST, false);
    setSerialConnected(PORT, false);

    setSerialConnected(PORT, true);
    setWledBound(WLED_HOST, true);
    expect(localOutputsSnapshot().driven).toEqual({ kind: "serial", portName: PORT });

    setSerialConnected(PORT, false);
    setSerialConnected(PORT, true);
    expect(localOutputsSnapshot().driven).toEqual({ kind: "wled", ip: WLED_HOST });
    expect(serialEntry(localOutputsSnapshot())).toMatchObject({ portName: PORT, connected: true });
  });
});

describe("boot-time port rejection", () => {
  it.each(["PORT_UNSUPPORTED", "CONNECT_IO_ERROR"] as const)(
    "takes usb out of the session on %s, says why, and saves nothing",
    (reason) => {
      setWledBound(WLED_HOST, false);
      const saved = getWorld().shellState?.lastOutputTargets;
      emitted.length = 0;

      rejectSerialPort(PORT, reason);

      const runtime = emitted.find((entry) => entry.event === LIGHTING_EVENTS.RUNTIME_CHANGED)?.payload;
      expect(runtime).toMatchObject({ usbHeldOutReason: "portRefused" });
      expect((runtime as LightingRuntimeSnapshot).selectedTargets).not.toContain("usb");
      expect(getWorld().shellState?.lastOutputTargets).toEqual(saved);
      expect(serialEntry(localOutputsSnapshot())).toMatchObject({ connected: false, status: { code: reason } });
    },
  );
});

describe("displays", () => {
  const announced = () =>
    emitted.filter((entry) => entry.event === DISPLAY_EVENTS.CHANGED).map((entry) => entry.payload as DisplaySnapshot);

  const last = () => announced().slice(-1)[0];

  afterEach(() => vi.useRealTimers());

  it("follow the chosen one, wait for it, say that it is missing and come back to it", async () => {
    const chosen = await dispatch<ChooseCaptureDisplayResult>(DISPLAY_COMMANDS.CHOOSE_CAPTURE_DISPLAY, { displayId: "display-2" });
    expect(chosen.status.code).toBe("CAPTURE_DISPLAY_SAVED");
    expect(chosen.snapshot.capture).toMatchObject({ state: "chosen", displayId: "display-2" });
    expect(getWorld().shellState.selectedDisplayId).toBe("display-2");
    const second = getWorld().displays[1]!;
    vi.useFakeTimers();

    unplugDisplay("display-2");
    const seen = { name: "DELL U2723QE", width: 2560, height: 1440 };
    expect(last()?.capture).toEqual({ state: "waiting", displayId: null, ...seen });
    vi.advanceTimersByTime(10_000);
    expect(last()?.capture).toEqual({ state: "missing", displayId: null, ...seen });
    plugDisplay(second);

    expect(last()?.capture).toMatchObject({ state: "chosen", displayId: "display-2" });
    const revisions = announced().map((snapshot) => snapshot.revision);
    expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
    expect(new Set(revisions).size).toBe(4);
    vi.useRealTimers();
    expect(await dispatch(DISPLAY_COMMANDS.GET_DISPLAYS)).toEqual(last());
  });

  it("say of an older version's choice only that it is gone", () => {
    vi.useFakeTimers();
    patchShellStateAsRust({ selectedDisplayId: "display-9" });
    expect(followDisplays().capture.state).toBe("waiting");
    vi.advanceTimersByTime(10_000);
    expect(last()?.capture).toEqual({ state: "earlierMissing", displayId: "display-1", name: null, width: null, height: null });
  });

  it("refuse a choice of one that is not connected, and save nothing", async () => {
    const refused = await dispatch<ChooseCaptureDisplayResult>(DISPLAY_COMMANDS.CHOOSE_CAPTURE_DISPLAY, { displayId: "gone" });
    expect(refused.status.code).toBe("CAPTURE_DISPLAY_NOT_FOUND");
    expect(getWorld().shellState.selectedDisplayId).toBeUndefined();
    expect(announced()).toEqual([]);
  });
});

describe("WLED binding", () => {
  it("saves the device it binds, and the registry shows it", () => {
    setWledBound(WLED_HOST, true);

    expect(getWorld().wled.connectedHost).toBe(WLED_HOST);
    expect(savedWledSink(getWorld().shellState)).toEqual({ ip: WLED_HOST, port: 4048, ledCount: 120, protocol: "ddp" });
    expect(localOutputsSnapshot().outputs).toContainEqual(expect.objectContaining({ kind: "wled", ip: WLED_HOST }));
  });

  it("unbinding is not a failure", () => {
    setWledBound(WLED_HOST, false);

    expect(getWorld().wled.connectedHost).toBeNull();
    expect(savedWledSink(getWorld().shellState)).toBeUndefined();
    // A restore note would make the page render a fault the user did not cause.
    expect(localOutputsSnapshot().wledRestore).toBeNull();
  });

  it("ignores a host that is not in the world", () => {
    setWledBound(WLED_HOST, true);
    emitted.length = 0;
    setWledBound("10.0.0.1", true);
    expect(getWorld().wled.connectedHost).toBe(WLED_HOST);
    expect(emitted).toEqual([]);
  });
});
