/**
 * The shell's notice queue: every status message the shell raises, in one
 * ordered list rendered through one slot. The reasoning — why one slot, why
 * conditions never time out, why the order is what it is — is in
 * docs/architecture/ui-and-shell.md ("Every shell notice goes through one
 * queue and one slot").
 */

import type { TranslationKey } from "@/features/i18n/catalogue";
import type { DeviceCategory } from "@/features/device/model/deviceCategories";
import { SECTION_IDS, type SectionId, type UIMode } from "@/shared/contracts/shell";

export const NOTICE_SEVERITY = {
  ERROR: "error",
  WARNING: "warning",
  INFO: "info",
} as const;

export type NoticeSeverity = (typeof NOTICE_SEVERITY)[keyof typeof NOTICE_SEVERITY];

/** Spoken and read ahead of every message, so severity never rests on colour alone. */
export const NOTICE_SEVERITY_LABEL: Record<NoticeSeverity, TranslationKey> = {
  [NOTICE_SEVERITY.ERROR]: "shell:notices.severity.error",
  [NOTICE_SEVERITY.WARNING]: "shell:notices.severity.warning",
  [NOTICE_SEVERITY.INFO]: "shell:notices.severity.info",
};

/**
 * A condition describes a state that is still true and leaves when the state
 * does; an event reports something that happened and leaves on its source's
 * timer (held while the user is reading it) or its ×.
 */
export type NoticeKind = "condition" | "event";

/** Queue tiers, highest priority first. */
export const NOTICE_TIER = {
  ERROR_CONDITION: 1,
  ERROR_EVENT: 2,
  WARNING: 3,
  INFO: 4,
} as const;

export type NoticeTier = (typeof NOTICE_TIER)[keyof typeof NOTICE_TIER];

export const SHELL_NOTICE_IDS = {
  CAPTURE_PERMISSION: "capture-permission",
  CAPTURE_STALLED: "capture-stalled",
  CAPTURE_DISPLAY: "capture-display",
  PICTURE_BLACK: "picture-black",
  OUTPUT_FAILING: "output-failing",
  WORKER_STOPPED: "worker-stopped",
  WLED_LENGTH_MISMATCH: "wled-length-mismatch",
  OUTPUT_NONE: "output-none",
  CALIBRATION_REQUIRED: "calibration-required",
  START_FAILED: "start-failed",
  STOP_FAILED: "stop-failed",
  PREVIEW_OPEN_FAILED: "preview-open-failed",
  HUE_LEFT_OUT: "hue-left-out",
  HUE_READY: "hue-ready",
  HUE_NOT_STARTED: "hue-not-started",
  USB_LEFT_OUT: "usb-left-out",
  HUE_BOOT_RETRY: "hue-boot-retry",
  USB_DISCONNECTED: "usb-disconnected",
  USB_UNSUPPORTED: "usb-unsupported",
  STRIP_OFF: "strip-off",
  SWITCHED_OFF: "switched-off",
  SWITCH_NOT_SAVED: "switch-not-saved",
  NO_LIGHT_ON: "no-light-on",
  HUE_COLOR: "hue-color",
  OUTPUT_CHECKING: "output-checking",
  LED_SETUP_NEXT: "led-setup-next",
  ONBOARDING: "onboarding",
  UPDATE_CHECK_FAILED: "update-check-failed",
  SETTINGS_NOT_SAVED: "settings-not-saved",
} as const;

/** One light in trouble: each has a line and an occurrence of its own. */
export type LightFaultNoticeId = `light-fault:${string}`;

export function lightFaultNoticeId(lightId: string): LightFaultNoticeId {
  return `light-fault:${lightId}`;
}

export type ShellNoticeId = (typeof SHELL_NOTICE_IDS)[keyof typeof SHELL_NOTICE_IDS] | LightFaultNoticeId;

/**
 * A screen that shows a condition on its own surface. A notice that names one
 * in `shownBy` stays out of the strip while that screen is on view, and comes
 * back as the same occurrence — a × still holds — once the user leaves it.
 */
export const NOTICE_VIEW = {
  /** Full mode, Devices → Hue: the bridge card and channel map. */
  DEVICES_HUE: "devices/hue",
} as const;

export type NoticeView = (typeof NOTICE_VIEW)[keyof typeof NOTICE_VIEW] | `devices/strip:${string}`;

/** Full mode, Devices → that strip's own page. */
export function stripNoticeView(stripId: string): NoticeView {
  return `devices/strip:${stripId}`;
}

export interface NoticeViewInput {
  uiMode: UIMode;
  activeSection: SectionId;
  /** LED Setup covers the Devices page while it is open. */
  ledSetup: { stripId: string | null } | null;
  /** The category the mounted Devices page shows, or `null` when it is not mounted. */
  visibleDeviceCategory: DeviceCategory | null;
  /** The saved strip whose page that is, or `null`. */
  visibleStripId: string | null;
}

/** The screen on view, if it is one a notice can defer to. Compact has none. */
export function currentNoticeView({ uiMode, activeSection, ledSetup, visibleDeviceCategory, visibleStripId }: NoticeViewInput): NoticeView | null {
  if (uiMode !== "full" || activeSection !== SECTION_IDS.DEVICES || ledSetup !== null) return null;
  if (visibleDeviceCategory === "hue") return NOTICE_VIEW.DEVICES_HUE;
  return visibleStripId === null ? null : stripNoticeView(visibleStripId);
}

export function isShownByView(notice: Pick<ShellNotice, "shownBy">, view: NoticeView | null): boolean {
  return view !== null && notice.shownBy === view;
}

/**
 * Where a notice repeats what stands there already, in the light's own word or on the stage, and leads
 * to the same page: it gets no line there. It is still spoken, since nobody hears a word change.
 */
export const NOTICE_SAID_ON = {
  /** Wherever the lights are listed with their words: compact, and Lights in the full window. */
  LIGHTS: "lights",
  /** Compact alone, which has no room to say it twice. */
  COMPACT: "compact",
} as const;

export type NoticeSaidOn = (typeof NOTICE_SAID_ON)[keyof typeof NOTICE_SAID_ON];

/** What the screen on view says by itself; none on the pages where no light is in sight. */
export function saidOnView({ uiMode, activeSection }: Pick<NoticeViewInput, "uiMode" | "activeSection">): readonly NoticeSaidOn[] {
  if (uiMode === "compact") return SAID_IN_COMPACT;
  return activeSection === SECTION_IDS.LIGHTS ? SAID_ON_LIGHTS : SAID_NOWHERE;
}

const SAID_IN_COMPACT = [NOTICE_SAID_ON.LIGHTS, NOTICE_SAID_ON.COMPACT];
const SAID_ON_LIGHTS = [NOTICE_SAID_ON.LIGHTS];
const SAID_NOWHERE: readonly NoticeSaidOn[] = [];

export interface NoticeAction {
  label: string;
  onClick: () => void;
  /** Goes to another screen, which the strip marks with a trailing arrow. */
  navigates?: boolean;
  /** Keeps the button on screen, inert, while its work is in flight. */
  pending?: boolean;
  /** Pressing it answers the notice, which goes at once: under the pointer it would be held up. */
  dismisses?: boolean;
  testId?: string;
}

export interface ShellNotice {
  id: ShellNoticeId;
  tier: NoticeTier;
  severity: NoticeSeverity;
  kind: NoticeKind;
  /**
   * One sentence — the strip's only text. Compact cuts it with an ellipsis
   * and offers the rest behind the toggle, so lead with what happened.
   */
  message: string;
  /** Onboarding's "1/3". */
  step?: string;
  action?: NoticeAction;
  /**
   * A second way out, shown only where the strip has room: full mode, or an
   * expanded compact slot — never the compact line, which has room for one.
   */
  secondaryAction?: NoticeAction;
  /** Shows a ×. Events always have one; of the conditions, onboarding, the failed settings save and a light in trouble. */
  dismissible: boolean;
  /**
   * Names a dismiss that does more than hide this occurrence. In full mode it
   * replaces the × with a text button; in compact the × carries it as its
   * accessible name and tooltip.
   */
  dismissLabel?: string;
  /** Runs after the queue hides the notice — onboarding persists its completion here. */
  onDismiss?: () => void;
  /**
   * The value the source raised. A new identity, or the notice leaving and
   * coming back, is a new occurrence: a × hides one occurrence, not the id.
   */
  source: unknown;
  testId: string;
  data?: Record<`data-${string}`, string>;
  /** The screen that already says this; see `NOTICE_VIEW`. */
  shownBy?: NoticeView;
  /** The screens that say it where the light is; see `NOTICE_SAID_ON`. */
  saidOn?: NoticeSaidOn;
}

/** Tier first, then the order the builder listed them in. Stable. */
export function orderNotices<T extends Pick<ShellNotice, "tier">>(notices: readonly T[]): T[] {
  return notices
    .map((notice, index) => ({ notice, index }))
    .sort((a, b) => a.notice.tier - b.notice.tier || a.index - b.index)
    .map(({ notice }) => notice);
}
