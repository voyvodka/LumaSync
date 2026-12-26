/**
 * These eleven commands were listed as "answered, the calling state machine
 * advances" and were not answered at all — the list they sat in only fed a
 * compile-time guard, so `handlerFor` returned `undefined` and the browser
 * branch threw. `update_tray_labels` fires during bootstrap, so that was an
 * unhandled rejection on every launch.
 *
 * A type check cannot catch that: the handler table compiled fine, because
 * the failure was a command being absent from it rather than wrong in it. So
 * the guard has to be a runtime one, and it asserts the thing that was false —
 * that every command the contracts declare is actually answerable.
 */

import { beforeEach, describe, expect, it } from "vitest";

import { APP_LIGHT_COMMANDS } from "../../src/shared/contracts/appLight";
import { DISPLAY_OVERLAY_COMMANDS } from "../../src/shared/contracts/display";
import { LIGHTING_RUNTIME_COMMANDS } from "../../src/shared/contracts/lightingRuntime";
import { PLATFORM_COMMANDS } from "../../src/shared/contracts/platform";
import { LED_TEST_COMMANDS } from "../../src/shared/contracts/ledTest";
import { ON_SCREEN_COMMANDS, ON_SCREEN_STATUS } from "../../src/shared/contracts/onScreen";
import { SHELL_COMMANDS } from "../../src/shared/contracts/shell";
import { handlerFor, INTENTIONALLY_UNMAPPED, PASSTHROUGH_COMMANDS } from "../handlers";
import { SCENARIOS } from "../scenarios";
import { setWorld } from "../state";
import { resetOnScreen } from "../handlers/onScreen";

beforeEach(() => {
  setWorld(SCENARIOS.furnished.build());
  resetOnScreen();
});

const call = (command: string) => {
  const handler = handlerFor(command);
  expect(handler, `no handler for ${command}`).toBeDefined();
  return handler?.(undefined);
};

describe("commands whose effect needs a window the browser does not have", () => {
  it("answers the bootstrap tray push instead of throwing", () => {
    // The one that made this visible: it runs on every launch, before the
    // user touches anything.
    expect(() => call(SHELL_COMMANDS.UPDATE_TRAY_LABELS)).not.toThrow();
  });

  it.each([
    ON_SCREEN_COMMANDS.CLOSE,
    DISPLAY_OVERLAY_COMMANDS.CLOSE_DISPLAY_OVERLAY,
    DISPLAY_OVERLAY_COMMANDS.UPDATE_DISPLAY_OVERLAY_PREVIEW,
    PLATFORM_COMMANDS.SHOW_NOTIFICATION,
    PLATFORM_COMMANDS.REQUEST_NOTIFICATION_PERMISSION,
    PLATFORM_COMMANDS.OPEN_LOG_DIR,
  ])("answers %s", (command) => {
    expect(() => call(command)).not.toThrow();
  });

  it("opens a test overlay only on a display that is connected", () => {
    const open = (displayId: string) => handlerFor(DISPLAY_OVERLAY_COMMANDS.OPEN_DISPLAY_OVERLAY)?.({ displayId });
    expect(open("display-1")).toMatchObject({ ok: true, code: "OVERLAY_OPENED" });
    expect(open("gone")).toMatchObject({ ok: false, code: "OVERLAY_DISPLAY_NOT_FOUND" });
  });

  const openOnScreen = () => handlerFor(ON_SCREEN_COMMANDS.OPEN)?.({ payload: { show: "delay" } });

  it("reads back the session the caller just opened and closed", () => {
    expect(openOnScreen()).toMatchObject({ session: { state: "open", show: "delay" }, status: { code: ON_SCREEN_STATUS.OPENED } });
    expect(openOnScreen()).toMatchObject({ status: { code: ON_SCREEN_STATUS.UPDATED } });
    expect(call(ON_SCREEN_COMMANDS.CLOSE)).toMatchObject({ session: { state: "closed", endedBy: "done" }, status: { code: ON_SCREEN_STATUS.CLOSED } });
  });

  it.each([
    ["a mode", LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, { request: { origin: "user", mode: { kind: "ambilight" } } }, "modeChosen"],
    ["a test", LED_TEST_COMMANDS.START, { payload: { pattern: { kind: "guide" }, brightness: 0.5 } }, "modeChosen"],
    ["LED Setup", APP_LIGHT_COMMANDS.HOLD_APP_LIGHTS, { held: true, reason: "ledSetup" }, "ledSetup"],
  ])("ends what is set on the screen with %s, as Rust does", (_what, command, args, endedBy) => {
    openOnScreen();
    handlerFor(command)?.(args);
    expect(call(ON_SCREEN_COMMANDS.GET)).toEqual({ state: "closed", endedBy });
  });

  it("leaves nothing on the unmapped list without a runtime answer", () => {
    // The list is allowed to be non-empty again, but anything on it is a
    // command that throws in the browser — which is what this file exists to
    // stop being an accident.
    expect(INTENTIONALLY_UNMAPPED).toEqual([]);
  });

  it("does not answer the commands that must reach the real backend", () => {
    // The mirror of the above: a fixture for these would make the one control
    // with genuine backend consequences the fakest thing in the app.
    for (const command of PASSTHROUGH_COMMANDS) {
      expect(handlerFor(command), `${command} must stay unhandled`).toBeUndefined();
    }
  });
});
