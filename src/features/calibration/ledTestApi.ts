/** The LED tests over IPC. A call that fails answers a coded failure and never throws. */

import {
  LED_TEST_COMMANDS,
  LED_TEST_STATUS,
  type LedTestPatternResult,
  type StartLedTestPatternPayload,
} from "@/shared/contracts/ledTest";
import { parseCommandError } from "@/shared/contracts/status";
import { invokeCommand, type CommandInvoker } from "@/shared/ipcApi";

function failedTestResult(error: unknown): LedTestPatternResult {
  return {
    active: false,
    previewOnly: false,
    runId: null,
    status: {
      code: LED_TEST_STATUS.PATTERN_RUNTIME_ERROR,
      message: parseCommandError(error).message,
      details: null,
    },
  };
}

/** Start a synthetic LED test pattern, overriding whatever lighting mode is currently active. */
export async function startLedTestPattern(
  payload: StartLedTestPatternPayload,
  invoker: CommandInvoker = invokeCommand,
): Promise<LedTestPatternResult> {
  try {
    return await invoker(LED_TEST_COMMANDS.START, { payload });
  } catch (error) {
    console.error("[LumaSync] start_led_test_pattern failed:", error);
    return failedTestResult(error);
  }
}

/** Stop the active LED test pattern and restore whatever mode it was superseding. */
export async function stopLedTestPattern(
  invoker: CommandInvoker = invokeCommand,
): Promise<LedTestPatternResult> {
  try {
    return await invoker(LED_TEST_COMMANDS.STOP);
  } catch (error) {
    console.error("[LumaSync] stop_led_test_pattern failed:", error);
    // A transport rejection means the test may still be running — reporting
    // PATTERN_STOPPED here would claim a stop that never happened.
    return failedTestResult(error);
  }
}
