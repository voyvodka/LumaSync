import type { CommandStatusOf } from "./status";

export const DISPLAY_COMMANDS = {
  /** The connected displays and where the light comes from. */
  GET_DISPLAYS: "get_displays",
  /** Save which display the lights follow; `null` follows the main one. */
  CHOOSE_CAPTURE_DISPLAY: "choose_capture_display",
} as const;

export const DISPLAY_OVERLAY_COMMANDS = {
  OPEN_DISPLAY_OVERLAY: "open_display_overlay",
  CLOSE_DISPLAY_OVERLAY: "close_display_overlay",
  UPDATE_DISPLAY_OVERLAY_PREVIEW: "update_display_overlay_preview",
} as const;

/** Opaque identifier for a physical display, as reported by the OS. */
export type DisplayId = string;

export type OverlaySegment = "top" | "right" | "bottom" | "left";

export interface OverlayPreviewCounts {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface OverlayPreviewSequenceItem {
  segment: OverlaySegment;
  localIndex: number;
}

/** Full preview state pushed to the calibration overlay window. */
export interface OverlayPreviewPayload {
  counts: OverlayPreviewCounts;
  bottomMissing: number;
  cornerOwnership: "horizontal" | "vertical";
  visualPreset: "subtle" | "vivid";
  sequence: OverlayPreviewSequenceItem[];
  frameMs?: number | null;
  /**
   * Optional display the preview targets. When absent the backend uses the
   * previously-opened overlay display or primary as fallback. Added in v1.4
   * so multi-monitor test-pattern previews honor the user's
   * capture-source selection without adding a separate command surface.
   */
  displayId?: DisplayId;
}

/** Sent to the main window when the {@link DisplaySnapshot} changed, which is its payload. */
export const DISPLAYS_CHANGED_EVENT = "displays://changed";

export const DISPLAY_EVENTS = {
  CHANGED: DISPLAYS_CHANGED_EVENT,
} as const;

/** One enumerated display's geometry and identity, offered for capture-source selection. Pixels are physical. */
export interface DisplayInfo {
  /** Compare it, never parse it. */
  id: DisplayId;
  label: string;
  /** A laptop's own panel. */
  builtIn: boolean;
  width: number;
  height: number;
  x: number;
  y: number;
  scaleFactor: number;
  isPrimary: boolean;
}

/** Why the light comes from where it does. */
export const CAPTURE_DISPLAY_STATE = {
  /** Nothing chosen: follows the main display. */
  MAIN: "main",
  /** The chosen display is connected. Says which display was matched, not that its capture opened:
   *  a capture that cannot open is told by `RuntimeHealth` alone. */
  CHOSEN: "chosen",
  /** Missing for a moment, or no display at all. */
  WAITING: "waiting",
  /** Missing for longer. Never with a `displayId`: the lights stay dark until it is back. */
  MISSING: "missing",
  /** Several look like it and none can be singled out. The main display stands in. */
  UNSURE: "unsure",
  /** A choice of an older version that was never matched to a display. The main one stands in. */
  EARLIER_MISSING: "earlierMissing",
} as const;

export type CaptureDisplayState = (typeof CAPTURE_DISPLAY_STATE)[keyof typeof CAPTURE_DISPLAY_STATE];

export interface CaptureDisplayStatus {
  state: CaptureDisplayState;
  /** Where the light comes from now. `null` while it waits. */
  displayId: DisplayId | null;
  /** The chosen display as last seen; `null` when nothing is chosen or it was never seen. */
  name: string | null;
  width: number | null;
  height: number | null;
}

/** `get_displays`, and the payload of {@link DISPLAY_EVENTS}`.CHANGED`. */
export interface DisplaySnapshot {
  /** Grows with every change; a listener drops anything not newer than what it holds. */
  revision: number;
  displays: DisplayInfo[];
  capture: CaptureDisplayStatus;
  /** The chosen display was seen under another id or place than saved, and that could not be written. The next look tries again. */
  saveFailed: boolean;
}

/** `choose_capture_display`'s `status.code`. A failed write rejects with `SHELL_STATE_WRITE_FAILED`. */
export const CHOOSE_CAPTURE_DISPLAY_STATUS = {
  SAVED: "CAPTURE_DISPLAY_SAVED",
  /** Not connected. Nothing was written; `snapshot` is the fresh list. */
  NOT_FOUND: "CAPTURE_DISPLAY_NOT_FOUND",
} as const;

export type ChooseCaptureDisplayStatusCode =
  (typeof CHOOSE_CAPTURE_DISPLAY_STATUS)[keyof typeof CHOOSE_CAPTURE_DISPLAY_STATUS];

export interface ChooseCaptureDisplayResult {
  status: CommandStatusOf<ChooseCaptureDisplayStatusCode>;
  snapshot: DisplaySnapshot;
}

/** A display the user chose, as last seen. Written by Rust alone. */
export interface SavedDisplay {
  /** The system's stable name for it. Absent while only a listing without identities has seen it. */
  key?: DisplayId;
  /** EDID maker and product, "AUS2787". Shared by every unit of a model. */
  model?: string;
  /** This very monitor: 16 hex digits. Absent when it names no serial number. */
  unit?: string;
  /** One just like it was connected together with it: only `key` is trusted. Never unset. */
  twin?: boolean;
  /** Where such ones stood when last seen beside it. One of them left on another port may be this one. */
  twinKeys?: DisplayId[];
  name?: string;
  width?: number;
  height?: number;
  /** `selectedDisplayId` as written with this record. Where the two differ, an older build has
   *  chosen since and the record is out of date. */
  legacyId?: string;
}

/** Closed set — every `overlay_result` / `overlay_error_result` call in
 * `overlay_window.rs`. Do not add a frontend-only code here. */
export const DISPLAY_OVERLAY_STATUS = {
  OPENED: "OVERLAY_OPENED",
  CLOSED: "OVERLAY_CLOSED",
  OPEN_FAILED: "OVERLAY_OPEN_FAILED",
  /** The display asked for is not connected. */
  DISPLAY_NOT_FOUND: "OVERLAY_DISPLAY_NOT_FOUND",
  PREVIEW_SYNCED: "OVERLAY_PREVIEW_SYNCED",
  PREVIEW_SKIPPED: "OVERLAY_PREVIEW_SKIPPED",
  PREVIEW_SYNC_FAILED: "OVERLAY_PREVIEW_SYNC_FAILED",
} as const;

export type DisplayOverlayStatusCode =
  (typeof DISPLAY_OVERLAY_STATUS)[keyof typeof DISPLAY_OVERLAY_STATUS];

/** Frontend-synthesised: no display to target, so no command was issued. Kept
 * out of {@link DISPLAY_OVERLAY_STATUS} so that union stays exactly the wire set. */
export const OVERLAY_NO_DISPLAY = "OVERLAY_NO_DISPLAY" as const;

/** Thrown by `get_displays` / `choose_capture_display` / `open_display_overlay` / `close_display_overlay` /
 * `update_display_overlay_preview` as `Err("CODE: detail")`. Rejected before any
 * `overlay_result` is built, which is why they are not in {@link DISPLAY_OVERLAY_STATUS}. */
export const DISPLAY_COMMAND_ERRORS = {
  DISPLAY_LIST_FAILED: "DISPLAY_LIST_FAILED",
  OVERLAY_STATE_LOCK_FAILED: "OVERLAY_STATE_LOCK_FAILED",
  OVERLAY_PREVIEW_EVAL_FAILED: "OVERLAY_PREVIEW_EVAL_FAILED",
  OVERLAY_PREVIEW_SERIALIZE_FAILED: "OVERLAY_PREVIEW_SERIALIZE_FAILED",
  OVERLAY_WINDOW_OPEN_FAILED: "OVERLAY_WINDOW_OPEN_FAILED",
  OVERLAY_WINDOW_POSITION_FAILED: "OVERLAY_WINDOW_POSITION_FAILED",
  OVERLAY_WINDOW_SIZE_FAILED: "OVERLAY_WINDOW_SIZE_FAILED",
  OVERLAY_WINDOW_CLICKTHROUGH_FAILED: "OVERLAY_WINDOW_CLICKTHROUGH_FAILED",
  OVERLAY_WINDOW_CLOSE_FAILED: "OVERLAY_WINDOW_CLOSE_FAILED",
} as const;

export type DisplayCommandErrorCode =
  (typeof DISPLAY_COMMAND_ERRORS)[keyof typeof DISPLAY_COMMAND_ERRORS];

/** What `DisplayTargetSnapshot.blockedCode` can hold: a wire code, or the
 * frontend's own "there was nothing to open". */
export type DisplayTargetBlockedCode =
  | DisplayOverlayStatusCode
  | typeof OVERLAY_NO_DISPLAY;

export interface DisplayOverlayCommandResult {
  ok: boolean;
  code: DisplayOverlayStatusCode;
  message: string;
  reason?: string | null;
}
