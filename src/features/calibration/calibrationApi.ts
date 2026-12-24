import { reportShellStateWrite } from "@/features/persistence/writeHealth";
import { invokeCommand } from "@/shared/ipcApi";

import {
  DISPLAY_COMMANDS,
  DISPLAY_OVERLAY_COMMANDS,
  type ChooseCaptureDisplayResult,
  type DisplayId,
  type DisplayOverlayCommandResult,
  type DisplaySnapshot,
  type OverlayPreviewPayload,
} from "@/shared/contracts/display";
import { parseCommandError } from "@/shared/contracts/status";

/** The connected displays and where the light comes from. */
export async function getDisplays(): Promise<DisplaySnapshot> {
  return invokeCommand(DISPLAY_COMMANDS.GET_DISPLAYS);
}

async function sendChoice(displayId: DisplayId | null): Promise<ChooseCaptureDisplayResult> {
  try {
    return await invokeCommand(DISPLAY_COMMANDS.CHOOSE_CAPTURE_DISPLAY, { displayId });
  } catch (error) {
    // Rust writes this one, so the window's own write queue never hears that it failed.
    if (parseCommandError(error).code === "SHELL_STATE_WRITE_FAILED") reportShellStateWrite(false);
    throw error;
  }
}

let lastChoice: Promise<unknown> = Promise.resolve();

/**
 * Save which display the lights follow; `null` follows the main one. Each choice is sent once the
 * one before it has answered: two invokes from one window are not ordered with each other, and the
 * older one written last would stay saved and captured.
 */
export function chooseCaptureDisplay(displayId: DisplayId | null): Promise<ChooseCaptureDisplayResult> {
  const answer = lastChoice.then(() => sendChoice(displayId));
  lastChoice = answer.catch(() => undefined);
  return answer;
}

/** Open the fullscreen calibration overlay window on the given display. */
export async function openDisplayOverlay(
  displayId: DisplayId,
  preview?: OverlayPreviewPayload,
): Promise<DisplayOverlayCommandResult> {
  return invokeCommand(DISPLAY_OVERLAY_COMMANDS.OPEN_DISPLAY_OVERLAY, {
    displayId,
    preview,
  });
}

export async function closeDisplayOverlay(displayId: DisplayId): Promise<DisplayOverlayCommandResult> {
  return invokeCommand(DISPLAY_OVERLAY_COMMANDS.CLOSE_DISPLAY_OVERLAY, { displayId });
}

/** Push updated preview content (colors/regions) to the currently open calibration overlay. */
export async function updateDisplayOverlayPreview(
  preview: OverlayPreviewPayload,
): Promise<DisplayOverlayCommandResult> {
  return invokeCommand(DISPLAY_OVERLAY_COMMANDS.UPDATE_DISPLAY_OVERLAY_PREVIEW, {
    preview,
  });
}
