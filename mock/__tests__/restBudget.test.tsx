/**
 * What the whole page does while nothing happens. Every hook, store and screen is the real one, on
 * the mock's furnished world, so a poll or a render added anywhere is counted here.
 */

import { act, cleanup, render } from "@testing-library/react";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { Providers } from "@/app/providers";
import { initI18n } from "@/features/i18n/i18n";
import { __resetPreferencesForTests } from "@/features/persistence/preferences";
import { __resetRuntimeHealthForTests } from "@/features/telemetry/runtimeHealthSource";
import { DEVICE_COMMANDS, DEVICE_EVENTS } from "@/shared/contracts/device";
import { DISPLAY_COMMANDS, DISPLAY_EVENTS } from "@/shared/contracts/display";
import { HUE_EVENTS, HUE_HEALTH_COMMANDS } from "@/shared/contracts/hueHealth";
import { LIGHTING_RUNTIME_COMMANDS, LIGHTING_EVENTS } from "@/shared/contracts/lightingRuntime";
import { SHELL_EVENTS, type ShellState } from "@/shared/contracts/shell";
import { TELEMETRY_EVENTS } from "@/shared/contracts/telemetry";
import { dispatch } from "../dispatch";
import { handleEventPluginCommand, isEventPluginCommand, listenerCount, resetEventBridge } from "../eventBridge";
import { emitMockEvent } from "../events";
import { runtimeHealth } from "../runtimeHealth";
import { SCENARIOS } from "../scenarios";
import { setWorld } from "../state";

const MINUTE = 60_000;

let commits = 0;
let asked: string[] = [];

async function openApp(state: Partial<ShellState>) {
  const world = SCENARIOS.furnished.build();
  setWorld({ ...world, shellState: { ...world.shellState, ...state } });
  mockWindows("main");
  mockIPC(async (command, payload) => {
    const args = payload as Record<string, unknown> | undefined;
    if (isEventPluginCommand(command)) return handleEventPluginCommand(command, args);
    asked.push(command);
    return dispatch(command, args);
  });
  await initI18n("en");
  render(
    <Profiler id="app" onRender={() => { commits += 1; }}>
      <Providers>
        <App />
      </Providers>
    </Profiler>,
  );
  await pass(2 * MINUTE);
  expect(commits).toBeGreaterThan(0);
  forget();
}

const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

function forget() {
  commits = 0;
  asked = [];
}

/** What Rust knows, read once: said again it is the same to the last field. */
async function whatRustKnows(): Promise<Array<[event: string, payload: unknown]>> {
  return [
    [TELEMETRY_EVENTS.HEALTH_CHANGED, runtimeHealth()],
    [LIGHTING_EVENTS.RUNTIME_CHANGED, await dispatch(LIGHTING_RUNTIME_COMMANDS.GET_LIGHTING_RUNTIME)],
    [HUE_EVENTS.HEALTH_CHANGED, await dispatch(HUE_HEALTH_COMMANDS.GET_HUE_HEALTH)],
    [DEVICE_EVENTS.LOCAL_OUTPUTS_CHANGED, await dispatch(DEVICE_COMMANDS.GET_LOCAL_OUTPUTS)],
    [DISPLAY_EVENTS.CHANGED, await dispatch(DISPLAY_COMMANDS.GET_DISPLAYS)],
  ];
}

const minuteWith = (said: Awaited<ReturnType<typeof whatRustKnows>>) =>
  act(async () => {
    for (const [event, payload] of said) await emitMockEvent(event, payload);
    await vi.advanceTimersByTimeAsync(MINUTE);
  });

beforeEach(() => {
  vi.useFakeTimers();
  // Both live as long as the page.
  __resetPreferencesForTests();
  __resetRuntimeHealthForTests();
  forget();
});

afterEach(() => {
  cleanup();
  resetEventBridge();
  vi.useRealTimers();
});

describe("ten still minutes", () => {
  it.each(["compact", "full"] as const)("of the %s window render nothing and ask for nothing", async (uiMode) => {
    await openApp({ uiMode });
    const reading = whatRustKnows();
    await pass(MINUTE);
    const said = await reading;
    // The display's is heard only where a screen shows one, so it alone may reach nobody here.
    const unheard = said.map(([event]) => event).filter((event) => listenerCount(event) === 0);
    expect(unheard.filter((event) => event !== DISPLAY_EVENTS.CHANGED)).toEqual([]);
    await minuteWith(said);
    forget();

    for (let minute = 0; minute < 10; minute++) await minuteWith(said);

    expect(commits).toBe(0);
    expect(asked).toEqual([]);
    // The next check for an update.
    expect(vi.getTimerCount()).toBe(1);
  });

  // The statistics are the one thing that polls, so they show that a poll would be counted.
  it("in the tray leave no poll alive, the statistics' included", async () => {
    await openApp({ uiMode: "full", showNerdStats: true });
    await pass(10_000);
    expect(asked.length).toBeGreaterThan(5);

    await act(() => emitMockEvent(SHELL_EVENTS.MAIN_WINDOW_VISIBILITY, { visible: false }));
    forget();
    await pass(10 * MINUTE);

    expect(commits).toBe(0);
    expect(asked).toEqual([]);
    expect(vi.getTimerCount()).toBe(1);
  });
});
