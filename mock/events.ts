/**
 * The half of the backend that is not `invoke`.
 *
 * Roughly a third of what the app reacts to never arrives as a command result.
 * The tray menu, the update progress bar and the cross-window mode sync are all driven by Tauri events pushed from Rust,
 * and until this file existed the mock answered every `invoke` faithfully and
 * then left all of them dead. The effect was worse than an obvious gap: the
 * signal readout rendered zeros in every scenario, which is indistinguishable
 * from the bug the "Hue only" scenario was built to reproduce.
 *
 * **One emit path, both runtimes.** `emit()` from `@tauri-apps/api/event` goes
 * out as `invoke("plugin:event|emit")`, and that command is deliberately absent
 * from `pluginHandlers` — so in the browser `eventBridge.ts` answers it, and
 * under `tauri:mock` it reaches Rust, which broadcasts back to
 * the webview. Neither branch is special-cased here; if the capability set ever
 * stops allowing `event:allow-emit`, the failure surfaces through
 * `reportEmitFailure` rather than as silence.
 */

import { emit } from "@tauri-apps/api/event";

import { UPDATER_EVENTS, type UpdateDownloadProgress } from "../src/shared/contracts/updater";
import {
  TELEMETRY_EVENTS,
} from "../src/shared/contracts/telemetry";
import { SHELL_EVENTS } from "../src/shared/contracts/shell";
import { runtimeHealth } from "./runtimeHealth";

/**
 * The window close intercept, re-exported so `DevPanel.tsx` has one import path
 * for every event it can fire. It has no `invoke` at all. The tray's items are
 * not events: Rust runs them itself, and the panel sends the request they make.
 */
export { SHELL_EVENTS };

function reportEmitFailure(event: string, err: unknown): void {
  console.error(
    `[LumaSync][mock] emitting "${event}" failed: ${String(err)}. In the browser this means \`eventBridge.ts\` did not answer the event plugin; under \`tauri:mock\` it usually means the capability set does not grant \`event:allow-emit\`.`,
  );
}

export async function emitMockEvent(event: string, payload?: unknown): Promise<void> {
  try {
    await emit(event, payload);
  } catch (err) {
    reportEmitFailure(event, err);
  }
}

// --- One-shot emitters -----------------------------------------------------

/**
 * The worker's push of the stall and link budget. The real one fires when they
 * change; here the panel's "Signal state" pick is the change.
 */
export async function emitRuntimeHealth(): Promise<void> {
  await emitMockEvent(TELEMETRY_EVENTS.HEALTH_CHANGED, runtimeHealth());
}

/**
 * A download that takes a few seconds and ends with `finished: true`.
 *
 * The real one runs over the network, so the two states worth reaching from
 * here are "a bar that moves" and "a server that sent no Content-Length" —
 * the second renders an indeterminate bar and used to be untestable without a
 * proxy.
 */
export async function emitUpdateDownload(options?: { withTotal?: boolean }): Promise<void> {
  const totalBytes = 42_000_000;
  const steps = 20;
  for (let i = 1; i <= steps; i += 1) {
    const payload: UpdateDownloadProgress = {
      downloadedBytes: Math.round((totalBytes / steps) * i),
      totalBytes: options?.withTotal === false ? null : totalBytes,
      finished: i === steps,
    };
    await emitMockEvent(UPDATER_EVENTS.DOWNLOAD_PROGRESS, payload);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}
