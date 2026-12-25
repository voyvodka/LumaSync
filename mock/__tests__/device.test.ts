/**
 * Contract tests for arg/response-shape bugs found by visual inspection.
 *
 * 1. The mode apply under `apply_outputs` (`applyLightingMode`) was once the
 *    `set_lighting_mode` fixture, which read `args.mode` while the bridge sent
 *    `{ payload }`: every mode applied as "off", so the capture-permission gate
 *    was unreachable and Solid could never start. The tests below pin the
 *    modes that fixture could not reach.
 * 2. `get_runtime_telemetry`'s Hue block never produced `lastErrorCode` and
 *    reported "Idle" for both an unreachable bridge and an expired key —
 *    collapsing exactly the distinction `get_hue_stream_status` already
 *    got right. See `hueRuntimeFault` in `mock/handlers/hue.ts`.
 * 3. The mode apply's capture-permission refusal sent `details:
 *    null` on `AMBILIGHT_MODE_START_FAILED`. Rust always puts the capture
 *    reason there (`lighting_mode.rs`), and `describeCaptureFailure` in
 *    `src/shared/contracts/capture.ts` reads it to pick the failure bucket
 *    the UI copy keys off — with `null` every mock-driven permission refusal
 *    rendered as an unclassified `internal` failure instead of `permission`.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { describeCaptureFailure } from "../../src/shared/contracts/capture";
import { DEVICE_COMMANDS, type HealthCheckResult, type SerialBaud } from "../../src/shared/contracts/device";
import { HUE_RUNTIME_STATES, HUE_RUNTIME_STATUS } from "../../src/shared/contracts/hue";
import type { FullTelemetrySnapshot } from "../../src/shared/contracts/telemetry";
import {
  LIGHTING_RUNTIME_COMMANDS,
  type ApplyOutputsRequest,
  type ApplyOutputsResult,
  type LightingRuntimeSnapshot,
} from "../../src/shared/contracts/lightingRuntime";
import { PREVIEW_COMMANDS, type LedTestPatternResult } from "../../src/shared/contracts/preview";
import { dispatch } from "../dispatch";
import { handlerFor } from "../handlers";
import { applyLightingMode } from "../handlers/device";
import { __resetMockLightingRuntime, dropLocalOutput, localOutputConnected } from "../handlers/lighting";
import { runtimeHealth } from "../runtimeHealth";
import { SCENARIOS } from "../scenarios";
import { getWorld, mutate, setWorld } from "../state";

const call = (command: string, args?: Record<string, unknown>) => {
  const handler = handlerFor(command);
  expect(handler, `no handler for ${command}`).toBeDefined();
  return handler?.(args);
};

describe("the mode apply reaches every mode", () => {
  beforeEach(() => {
    setWorld(SCENARIOS.furnished.build());
  });

  it("applies ambilight", () => {
    const result = applyLightingMode({ kind: "ambilight" });

    expect(result.mode.kind).toBe("ambilight");
    expect(result.active).toBe(true);
    expect(result.status.code).toBe("AMBILIGHT_MODE_STARTED");
  });

  it("refuses ambilight when capture permission is denied — the gate `args.mode` made unreachable", () => {
    setWorld(SCENARIOS["capture-denied"].build());
    const result = applyLightingMode({ kind: "ambilight" });

    expect(result.active).toBe(false);
    expect(result.status.code).toBe("AMBILIGHT_MODE_START_FAILED");
  });

  it("carries the real capture reason in `details`, not null, on a permission refusal", () => {
    setWorld(SCENARIOS["capture-denied"].build());
    const result = applyLightingMode({ kind: "ambilight" });

    expect(result.status.details).toBe("AMBILIGHT_CAPTURE_PERMISSION_DENIED");
    // The read the UI actually performs — `describeCaptureFailure` — must
    // land in the `permission` bucket, not fall through to `internal` the
    // way a `null` details always did.
    expect(describeCaptureFailure(result.status.details).bucket).toBe("permission");
  });

  it("applies solid mode — unreachable under the old `args.mode` read, which always fell back to 'off'", () => {
    const result = applyLightingMode({ kind: "solid" });

    expect(result.mode.kind).toBe("solid");
    expect(result.active).toBe(true);
    expect(result.status.code).toBe("SOLID_MODE_APPLIED");
  });
});

/**
 * The mode apply used to ignore `targets` entirely — every mode applied
 * regardless of whether USB or Hue was actually available, so the two gates
 * `apply_mode_change_inner` runs before ever touching the worker
 * (`src-tauri/src/commands/lighting_mode/transition.rs`, USB then Hue) were
 * both unreachable through the mock.
 *
 * `hue_output` (the thing the Hue gate actually tests) is `Some` only once
 * a Hue start has spawned a sender — `snapshot_hue_output_context`
 * (`src-tauri/src/commands/hue/state_store.rs`) reads
 * `owner.active_stream`, set only at start's step 4c and cleared by every
 * stop/gate-block/abort/reconnect path. `hue.streaming` is the mock's proxy
 * for that fact, not `hue.everActive` or `hue.reachable` — a bridge that is
 * reachable and paired but never started still leaves `hue_output` `None`.
 */
describe("the mode apply's USB and Hue gates fire in the same order apply_mode_change_inner does", () => {
  it("refuses a hue-target mode with DEVICE_NOT_CONNECTED before ever checking hue_output — USB gate runs first", async () => {
    // Both targets requested, neither available: real Rust's USB gate
    // (2023-2036) precedes its Hue gate (2039-2052), so DEVICE_NOT_CONNECTED
    // must win even though the Hue side would also refuse.
    const world = SCENARIOS.empty.build();
    setWorld(world);
    expect(world.serial.connectedPort).toBeNull();
    expect(world.wled.connectedHost).toBeNull();
    expect(world.hue.streaming).toBe(false);

    const result = applyLightingMode({ kind: "ambilight", targets: ["usb", "hue"] });

    expect(result.status.code).toBe("DEVICE_NOT_CONNECTED");
    expect(result.active).toBe(false);
  });

  it("refuses a hue-only target with HUE_NOT_READY when no Hue stream has ever gone live", async () => {
    const world = SCENARIOS.empty.build();
    setWorld(world);
    expect(world.hue.streaming).toBe(false);

    const result = applyLightingMode({ kind: "ambilight", targets: ["hue"] });

    expect(result.status.code).toBe("HUE_NOT_READY");
    expect(result.status.details).toBe("HUE_RUNTIME_GATE_FAILED");
    expect(result.active).toBe(false);
    // Gate refusals report the mode actually running, never an echo of the
    // request (`lighting_mode.rs`'s own invariant, restated in
    // `LIGHTING_MODE_GATE_STATUS`'s doc comment).
    expect(result.mode).toEqual(world.lighting.mode);
  });

  it("HUE_NOT_READY also fires while the bridge is reachable and paired but the stream was simply never started", async () => {
    // Reachable + valid credentials but `streaming: false` is exactly
    // "never-started" — not a fault at all — and must still gate, the same
    // as `hue_output.is_none()` does for an untouched runtime in Rust.
    const world = SCENARIOS.furnished.build();
    world.hue.streaming = false;
    setWorld(world);
    expect(world.hue.reachable).toBe(true);
    expect(world.hue.credentialValid).toBe(true);

    const result = applyLightingMode({ kind: "solid", targets: ["hue"] });

    expect(result.status.code).toBe("HUE_NOT_READY");
  });

  it("a gate refusal while a mode is running reports that mode as still active", async () => {
    // `make_result` derives `active` from the running mode, not the request.
    const world = SCENARIOS.furnished.build();
    world.hue.streaming = false;
    world.lighting.mode = { ...world.lighting.mode, kind: "solid" };
    setWorld(world);

    const result = applyLightingMode({ kind: "ambilight", targets: ["usb", "hue"] });

    expect(result.status.code).toBe("HUE_NOT_READY");
    expect(result.mode.kind).toBe("solid");
    expect(result.active).toBe(true);
  });

  it("a hue-target mode succeeds once the Hue stream is actually running", async () => {
    setWorld(SCENARIOS.furnished.build());
    expect(getWorld().hue.streaming).toBe(true);

    const result = applyLightingMode({ kind: "solid", targets: ["hue"] });

    expect(result.status.code).toBe("SOLID_MODE_APPLIED");
    expect(result.active).toBe(true);
  });

  it("a usb-only target mode is unaffected by an unready Hue bridge", async () => {
    const world = SCENARIOS.furnished.build();
    world.hue.streaming = false;
    world.hue.reachable = false;
    setWorld(world);

    const result = applyLightingMode({ kind: "ambilight", targets: ["usb"] });

    expect(result.status.code).toBe("AMBILIGHT_MODE_STARTED");
  });

  it("a WLED sink alone satisfies the USB gate, the same as UsbOutputPlan::Wled does in Rust", async () => {
    const world = SCENARIOS.empty.build();
    world.wled.devices = [{ host: "192.168.1.42", name: "WLED Panel", ledCount: 60, port: 4048, protocol: "ddp" }];
    world.wled.connectedHost = "192.168.1.42";
    setWorld(world);
    expect(world.serial.connectedPort).toBeNull();

    const result = applyLightingMode({ kind: "ambilight", targets: ["usb"] });

    expect(result.status.code).not.toBe("DEVICE_NOT_CONNECTED");
  });

  it("looking up a WLED address finds the device there, and nothing at an address no device has", () => {
    const world = SCENARIOS.empty.build();
    world.wled.devices = [{ host: "192.168.1.42", name: "WLED Panel", ledCount: 60, port: 4048, protocol: "ddp" }];
    setWorld(world);

    const found = call(DEVICE_COMMANDS.DISCOVER_WLED_DEVICES, { request: { ip: "192.168.1.42" } });
    expect(found).toMatchObject({ status: { code: "WLED_DISCOVERY_OK" }, devices: [{ ip: "192.168.1.42" }] });
    const nothing = call(DEVICE_COMMANDS.DISCOVER_WLED_DEVICES, { request: { ip: "192.168.1.99" } });
    expect(nothing).toMatchObject({ status: { code: "WLED_DISCOVERY_UNREACHABLE" }, devices: [] });
  });

  it("Off never gates — targets are irrelevant when the mode is being turned off", async () => {
    const world = SCENARIOS.empty.build();
    setWorld(world);

    const result = applyLightingMode({ kind: "off", targets: ["usb", "hue"] });

    expect(result.status.code).not.toBe("DEVICE_NOT_CONNECTED");
    expect(result.status.code).not.toBe("HUE_NOT_READY");
  });
});

/**
 * The mock's `apply_outputs` keeps the transaction's USB-only fallback: Hue is
 * started first, a `[usb, hue]` apply the Hue gate refuses runs again on USB,
 * and a start left retrying is cancelled so it does not run on unseen.
 */
describe("a [usb, hue] choice with the bridge unreachable falls back to USB", () => {
  async function choose(world: ReturnType<typeof SCENARIOS.furnished.build>) {
    world.hue.reachable = false;
    world.hue.streaming = false;
    world.lighting.mode = { kind: "off" };
    setWorld(world);
    __resetMockLightingRuntime();
    return (await dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, {
      request: { mode: { kind: "solid" }, targets: ["usb", "hue"], origin: "user" },
    })) as ApplyOutputsResult;
  }

  it("never-started runtime: gated start, then USB runs with Hue left out", async () => {
    const world = SCENARIOS.furnished.build();
    world.hue.everActive = false;

    const result = await choose(world);

    expect(result.outcome.hueStartCode).toBe(HUE_RUNTIME_STATUS.CONFIG_NOT_READY_GATE_BLOCKED);
    expect(result.status.code).toBe("OUTPUTS_APPLIED_PARTIAL");
    expect(result.outcome.hueLeftOut).toBe("unreachable");
    expect(result.outcome.applyStatus?.code).toBe("SOLID_MODE_APPLIED");
    expect(result.snapshot.activeTargets).toEqual(["usb"]);
    expect(getWorld().lighting.mode.kind).toBe("solid");
  });

  it("a runtime that was live reports a scheduled retry, which the fallback cancels", async () => {
    const result = await choose(SCENARIOS["hue-unreachable"].build());

    expect(result.outcome.hueStartCode).toBe(HUE_RUNTIME_STATUS.TRANSIENT_RETRY_SCHEDULED);
    expect(result.outcome.hueLeftOut).toBe("unreachable");
    expect(getWorld().lighting.mode.kind).toBe("solid");
    expect(getWorld().hue.streaming).toBe(false);
  });

  it("is no light on once the strip beside it is off, and the one the next mode asks", async () => {
    await choose(SCENARIOS["hue-unreachable"].build());
    const send = (request: Omit<ApplyOutputsRequest, "origin">) =>
      dispatch<ApplyOutputsResult>(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, { request: { ...request, origin: "user" } });

    const ended = await send({ targets: [] });
    expect(ended.snapshot.missingTargets).toEqual(["hue"]);
    expect(getWorld().shellState?.lightingMode?.kind).toBe("off");

    mutate((world) => {
      world.hue.reachable = true;
      world.hue.everActive = false;
    });
    const asked = await send({ mode: { kind: "solid" } });
    expect(asked.status.code).toBe("OUTPUTS_APPLIED");
    expect(asked.snapshot.activeTargets).toEqual(["hue"]);
  });
});

describe("a [usb, hue] choice with no strip connected runs on Hue", () => {
  async function chooseWithout(ledStrips: "saved" | "none") {
    const world = SCENARIOS["hue-only"].build();
    world.lighting.mode = { kind: "off" };
    if (ledStrips === "saved") world.shellState = { ...world.shellState, ledStrips: SCENARIOS["usb-only"].build().shellState.ledStrips };
    setWorld(world);
    __resetMockLightingRuntime();
    return (await dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, {
      request: { mode: { kind: "solid" }, targets: ["usb", "hue"], origin: "user" },
    })) as ApplyOutputsResult;
  }

  it("names a saved strip as left out, and nothing where none was ever added", async () => {
    const missing = await chooseWithout("saved");
    expect(missing.snapshot.activeTargets).toEqual(["hue"]);
    expect(missing.outcome.droppedTargets).toEqual(["usb"]);
    expect(missing.status.code).toBe("OUTPUTS_APPLIED_PARTIAL");

    const never = await chooseWithout("none");
    expect(never.snapshot.activeTargets).toEqual(["hue"]);
    expect(never.outcome.droppedTargets).toEqual([]);
    expect(never.status.code).toBe("OUTPUTS_APPLIED");
  });
});

describe("the mock's apply_outputs keeps the rules a caller can see", () => {
  beforeEach(() => {
    setWorld(SCENARIOS.furnished.build());
    __resetMockLightingRuntime();
  });

  it("Off stops the Hue stream as well as the strip", async () => {
    await dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, {
      request: { mode: { kind: "solid" }, targets: ["usb", "hue"], origin: "popup" },
    });
    expect(getWorld().hue.streaming).toBe(true);

    await dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, {
      request: { mode: { kind: "off" }, origin: "popup" },
    });

    expect(getWorld().lighting.mode.kind).toBe("off");
    expect(getWorld().hue.streaming).toBe(false);
  });

  it("a choice is saved, a USB unplug is not, and its return brings the output back", async () => {
    await dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, {
      request: { mode: { kind: "ambilight" }, targets: ["usb"], origin: "user" },
    });
    expect(getWorld().shellState?.lightingMode?.kind).toBe("ambilight");
    expect(getWorld().shellState?.lastOutputTargets).toEqual(["usb"]);

    dropLocalOutput("unplugged");
    const gone = (await dispatch(LIGHTING_RUNTIME_COMMANDS.GET_LIGHTING_RUNTIME)) as LightingRuntimeSnapshot;
    expect(gone.usbHeldOutReason).toBe("unpluggedLightsOff");
    expect(gone.mode.kind).toBe("off");
    expect(getWorld().shellState?.lastOutputTargets).toEqual(["usb"]);

    localOutputConnected();
    const back = (await dispatch(LIGHTING_RUNTIME_COMMANDS.GET_LIGHTING_RUNTIME)) as LightingRuntimeSnapshot;
    expect(back.usbHeldOutReason).toBeNull();
    expect(back.selectedTargets).toEqual(["usb"]);
  });
});

describe("the mock tells a test's window that the test ended", () => {
  const ended = async () =>
    ((await dispatch(LIGHTING_RUNTIME_COMMANDS.GET_LIGHTING_RUNTIME)) as LightingRuntimeSnapshot).endedTestRun;
  const startTest = () =>
    dispatch<LedTestPatternResult>(PREVIEW_COMMANDS.START_TEST_PATTERN, {
      payload: { pattern: { kind: "guide" }, brightness: 0.5, targets: ["usb"] },
    });
  const choose = (kind: "solid" | "ambilight" | "off") =>
    dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, {
      request: { mode: { kind }, targets: ["usb"], origin: "tray" },
    });

  beforeEach(() => {
    const world = SCENARIOS["usb-only"].build();
    world.lighting.mode = { kind: "off" };
    setWorld(world);
    __resetMockLightingRuntime();
  });

  it.each([
    ["its stop", () => dispatch(PREVIEW_COMMANDS.STOP_TEST_PATTERN)],
    ["a mode choice", () => choose("solid")],
    ["Off", () => choose("off")],
    ["an unplug", () => dropLocalOutput("unplugged")],
  ])("on %s", async (_, end) => {
    const first = await startTest();
    // A change to a running test keeps its run.
    expect((await startTest()).runId).toBe(first.runId);
    expect(await ended()).toBeLessThan(first.runId ?? 0);

    await end();

    expect(await ended()).toBe(first.runId);
    expect((await startTest()).runId).toBeGreaterThan(first.runId ?? 0);
  });

  it("on a mode that then fails to start", async () => {
    const test = await startTest();
    mutate((w) => {
      w.capture.permissionGranted = false;
    });
    await choose("ambilight");
    expect(await ended()).toBe(test.runId);
  });
});

describe("get_runtime_telemetry reports the real Hue fault state", () => {
  it("hue-unreachable reports Reconnecting with reconnect counts and a last error", () => {
    setWorld(SCENARIOS["hue-unreachable"].build());
    const snapshot = call(DEVICE_COMMANDS.GET_RUNTIME_TELEMETRY) as FullTelemetrySnapshot;

    expect(snapshot.hue).not.toBeNull();
    expect(snapshot.hue?.state).toBe(HUE_RUNTIME_STATES.RECONNECTING);
    expect(snapshot.hue?.lastErrorCode).toBe(HUE_RUNTIME_STATUS.TRANSIENT_RETRY_SCHEDULED);
    expect(snapshot.hue?.totalReconnects).toBeGreaterThan(0);
    expect(snapshot.hue?.failedReconnects).toBe(snapshot.hue?.totalReconnects);
    expect(snapshot.hue?.successfulReconnects).toBe(0);
  });

  it("hue-key-expired reports a last error consistent with AUTH_INVALID", () => {
    setWorld(SCENARIOS["hue-key-expired"].build());
    const snapshot = call(DEVICE_COMMANDS.GET_RUNTIME_TELEMETRY) as FullTelemetrySnapshot;

    expect(snapshot.hue).not.toBeNull();
    expect(snapshot.hue?.state).toBe(HUE_RUNTIME_STATES.FAILED);
    expect(snapshot.hue?.lastErrorCode).toBe(HUE_RUNTIME_STATUS.AUTH_INVALID_CREDENTIALS);
  });

  it("a streaming session reports Running with no last error", () => {
    setWorld(SCENARIOS.furnished.build());
    const snapshot = call(DEVICE_COMMANDS.GET_RUNTIME_TELEMETRY) as FullTelemetrySnapshot;

    expect(snapshot.hue?.state).toBe(HUE_RUNTIME_STATES.RUNNING);
    expect(snapshot.hue?.lastErrorCode).toBeNull();
  });
});

describe("a health check that listens at a speed", () => {
  beforeEach(() => {
    setWorld(SCENARIOS["usb-only"].build());
  });

  const check = (baudRate?: SerialBaud) =>
    dispatch<HealthCheckResult>(DEVICE_COMMANDS.RUN_HEALTH_CHECK, {
      portName: getWorld().serial.connectedPort,
      ...(baudRate === undefined ? {} : { baudRate }),
    });

  it("asks for a handshake without one, and listens in its place with one", async () => {
    const asked = await check();
    expect(asked.steps[asked.steps.length - 1]?.step).toBe("HANDSHAKE");
    expect(asked.firmwareVersion).not.toBeNull();

    const silent = await check(500000);
    expect(silent.steps[silent.steps.length - 1]).toMatchObject({ step: "SPEED", pass: true, code: "SERIAL_SPEED_UNCONFIRMED" });
    expect(silent).toMatchObject({ pass: true, firmwareVersion: null, roundTripMs: null, advertisedFirmwareProfile: null });

    mutate((w) => {
      w.serial.answersSpeed = true;
    });
    const heard = await check(500000);
    expect(heard.steps[heard.steps.length - 1]?.code).toBe("SERIAL_SPEED_CONFIRMED");
  });

  it("fails a board that answers no handshake, and passes it at a speed", async () => {
    mutate((w) => {
      w.serial.ports.find((port) => port.name === w.serial.connectedPort)!.firmwareProfile = null;
    });
    const asked = await check();
    expect(asked).toMatchObject({ pass: false, firmwareVersion: null });
    expect(asked.steps[asked.steps.length - 1]).toMatchObject({ step: "HANDSHAKE", code: "SERIAL_HEALTH_HANDSHAKE_TIMEOUT" });

    const listened = await check(500000);
    expect(listened).toMatchObject({ pass: true, firmwareVersion: null });
    expect(listened.steps[listened.steps.length - 1]?.step).toBe("SPEED");
  });
});

describe("the runtime health", () => {
  it("is polled as it is pushed", () => {
    setWorld(SCENARIOS["usb-only"].build());
    mutate((w) => {
      w.telemetry.captureRecovery = "retrying";
      w.telemetry.pictureBlack = true;
      w.telemetry.lastCaptureErrorCode = "AMBILIGHT_CAPTURE_FRAME_UNAVAILABLE";
      w.telemetry.lastCaptureErrorAtSecs = 90;
    });
    const { health } = call(DEVICE_COMMANDS.GET_RUNTIME_TELEMETRY) as FullTelemetrySnapshot;
    expect(health).toEqual(runtimeHealth());
    // A failure 90 seconds old is over.
    expect(health).toMatchObject({ captureFailureCode: null, captureRecovery: "retrying", pictureBlack: true, linkBaud: 115200 });
  });
});
