import type { TranslationKey } from "@/features/i18n/catalogue";
import {
  CREATE_HUE_AREA_STATUS,
  DELETE_HUE_AREA_STATUS,
  READ_HUE_AREA_STATUS,
  SAVE_HUE_AREA_STATUS,
  UNDO_HUE_AREA_STATUS,
  type CreateHueAreaStatusCode,
  type DeleteHueAreaStatusCode,
  type HueAreaPart,
  type ReadHueAreaStatusCode,
  type SaveHueAreaStatusCode,
  type UndoHueAreaStatusCode,
} from "@/shared/contracts/hueAreas";
import { HUE_RUNTIME_STATUS, HUE_STATUS } from "@/shared/contracts/hue";

/** The one thing to do about what a line says. */
export type HueAreaWayOut = "stopHue" | "readAgain";

/** What came of the last press, in a line under the area. */
export interface HueAreaMessage {
  text: TranslationKey;
  /** `false` ⇒ something went wrong, or was not done. */
  isGood?: boolean;
  /** The area it is about. */
  name?: string;
  /** What of it is not on the bridge. */
  parts?: readonly HueAreaPart[];
  /** Behind ⓘ, for support. */
  code?: string;
  wayOut?: HueAreaWayOut;
}

type Line = Omit<HueAreaMessage, "name" | "parts" | "code">;

const NOT_REACHED: Line = { text: "hue:areaEdit.says.notReached" };
const ADDRESS: Line = { text: "hue:runtime.writeback.codes.HUE_IP_INVALID" };
const GONE: Line = { text: "hue:areaEdit.says.gone" };
const IN_USE: Line = { text: "hue:areaEdit.says.inUse" };
const STOP_FIRST: Line = { text: "hue:areaEdit.says.lightsWhileLit", wayOut: "stopHue" };
const STILL_LIT: Line = { text: "hue:areaEdit.says.stillLit" };
const FULL: Line = { text: "hue:areaEdit.says.full" };
/** The page asks for a new pairing itself, and a change that landed says so in the line that takes it back. */
const SAYS_ITSELF = null;

// One table per command: a code Rust adds does not compile until it has a line.

export const READ_SAYS = {
  [READ_HUE_AREA_STATUS.READ]: SAYS_ITSELF,
  [READ_HUE_AREA_STATUS.GONE]: GONE,
  [READ_HUE_AREA_STATUS.NOT_REACHED]: { text: "hue:areaEdit.says.notRead", wayOut: "readAgain" },
  [HUE_STATUS.IP_INVALID]: ADDRESS,
  [HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED]: SAYS_ITSELF,
} satisfies Record<ReadHueAreaStatusCode, Line | null>;

export const CREATE_SAYS = {
  [CREATE_HUE_AREA_STATUS.CREATED]: SAYS_ITSELF,
  [CREATE_HUE_AREA_STATUS.IN_PART]: { text: "hue:areaEdit.says.inPart" },
  [CREATE_HUE_AREA_STATUS.LIST_CHANGED]: { text: "hue:areaEdit.says.listChanged" },
  [CREATE_HUE_AREA_STATUS.INVALID]: { text: "hue:areaEdit.says.invalid" },
  [CREATE_HUE_AREA_STATUS.REFUSED]: { text: "hue:areaEdit.says.createRefused" },
  [CREATE_HUE_AREA_STATUS.BRIDGE_FULL]: FULL,
  [CREATE_HUE_AREA_STATUS.NOT_REACHED]: NOT_REACHED,
  [CREATE_HUE_AREA_STATUS.UNKNOWN]: { text: "hue:areaEdit.says.createUnknown" },
  [HUE_STATUS.IP_INVALID]: ADDRESS,
  [HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED]: SAYS_ITSELF,
} satisfies Record<CreateHueAreaStatusCode, Line | null>;

export const SAVE_SAYS = {
  [SAVE_HUE_AREA_STATUS.SAVED]: SAYS_ITSELF,
  [SAVE_HUE_AREA_STATUS.IN_PART]: { text: "hue:areaEdit.says.inPart" },
  [SAVE_HUE_AREA_STATUS.NOTHING_TO_SAVE]: SAYS_ITSELF,
  [SAVE_HUE_AREA_STATUS.INVALID]: { text: "hue:areaEdit.says.invalid" },
  /** A question of its own, beside the button. */
  [SAVE_HUE_AREA_STATUS.ASK_FIRST]: SAYS_ITSELF,
  [SAVE_HUE_AREA_STATUS.CHANGED_ELSEWHERE]: { text: "hue:areaEdit.says.changed" },
  [SAVE_HUE_AREA_STATUS.IN_USE]: IN_USE,
  [SAVE_HUE_AREA_STATUS.LIGHTS_WHILE_LIT]: STOP_FIRST,
  [SAVE_HUE_AREA_STATUS.GONE]: GONE,
  [SAVE_HUE_AREA_STATUS.REFUSED]: { text: "hue:areaEdit.says.refused" },
  [SAVE_HUE_AREA_STATUS.NOT_REACHED]: NOT_REACHED,
  [SAVE_HUE_AREA_STATUS.UNKNOWN]: { text: "hue:areaEdit.says.saveUnknown" },
  [HUE_STATUS.IP_INVALID]: ADDRESS,
  [HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED]: SAYS_ITSELF,
} satisfies Record<SaveHueAreaStatusCode, Line | null>;

export const DELETE_SAYS = {
  [DELETE_HUE_AREA_STATUS.DELETED]: SAYS_ITSELF,
  [DELETE_HUE_AREA_STATUS.ASK_FIRST]: SAYS_ITSELF,
  [DELETE_HUE_AREA_STATUS.CHANGED_ELSEWHERE]: { text: "hue:areaEdit.says.changed" },
  [DELETE_HUE_AREA_STATUS.IN_USE]: IN_USE,
  [DELETE_HUE_AREA_STATUS.STILL_LIT]: STILL_LIT,
  [DELETE_HUE_AREA_STATUS.GONE]: GONE,
  [DELETE_HUE_AREA_STATUS.REFUSED]: { text: "hue:areaEdit.says.deleteRefused" },
  [DELETE_HUE_AREA_STATUS.NOT_REACHED]: NOT_REACHED,
  /** Settled by the page's own read; the line that takes it back says it where that fails too. */
  [DELETE_HUE_AREA_STATUS.UNKNOWN]: SAYS_ITSELF,
  [HUE_STATUS.IP_INVALID]: ADDRESS,
  [HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED]: SAYS_ITSELF,
} satisfies Record<DeleteHueAreaStatusCode, Line | null>;

export const UNDO_SAYS = {
  /** Said by what was undone. */
  [UNDO_HUE_AREA_STATUS.UNDONE]: SAYS_ITSELF,
  [UNDO_HUE_AREA_STATUS.IN_PART]: { text: "hue:areaEdit.says.undoneInPart" },
  [UNDO_HUE_AREA_STATUS.EXPIRED]: { text: "hue:areaEdit.says.expired" },
  [UNDO_HUE_AREA_STATUS.CHANGED_ELSEWHERE]: { text: "hue:areaEdit.says.undoChanged" },
  [UNDO_HUE_AREA_STATUS.IN_USE]: IN_USE,
  [UNDO_HUE_AREA_STATUS.LIGHTS_WHILE_LIT]: STOP_FIRST,
  [UNDO_HUE_AREA_STATUS.STILL_LIT]: { text: "hue:areaEdit.says.undoStillLit" },
  [UNDO_HUE_AREA_STATUS.GONE]: GONE,
  [UNDO_HUE_AREA_STATUS.REFUSED]: { text: "hue:areaEdit.says.refused" },
  [UNDO_HUE_AREA_STATUS.BRIDGE_FULL]: FULL,
  [UNDO_HUE_AREA_STATUS.NOT_REACHED]: NOT_REACHED,
  [UNDO_HUE_AREA_STATUS.UNKNOWN]: { text: "hue:areaEdit.says.undoUnknown" },
  [UNDO_HUE_AREA_STATUS.NOT_KEPT]: { text: "hue:areaEdit.says.notKept" },
  [HUE_STATUS.IP_INVALID]: ADDRESS,
  [HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED]: SAYS_ITSELF,
} satisfies Record<UndoHueAreaStatusCode, Line | null>;

/** The line for an answer, with the code where it reports a fault. */
export function saysOf<TCode extends string>(
  table: Record<TCode, Line | null>,
  code: TCode,
  more: Pick<HueAreaMessage, "name" | "parts"> = {},
): HueAreaMessage | null {
  const line = table[code];
  return line === null ? null : { ...line, ...more, code };
}
