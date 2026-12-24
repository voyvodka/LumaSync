import { shellStore } from "@/features/persistence/shellStore";
import type { LedChipType } from "@/shared/contracts/device";
import type { DisplayInfo } from "@/shared/contracts/display";
import type { LedStrip } from "@/shared/contracts/strips";
import { detectOsName } from "@/shared/lib/issueReport";
import { listDisplays } from "../calibrationApi";
import { primaryStrip, stripsOf } from "@/features/strips/model/stripSelectors";

/** What LED Setup reads before it can draw anything true: the displays, the saved one, and the strips. */
export interface LedSetupSource {
  displays: DisplayInfo[];
  selectedDisplayId: string | null;
  strips: readonly LedStrip[];
}

/** What LED Setup needs of the strip it edits: its chip, and the LED count a WLED device reported. */
export interface EditedStripFacts {
  chipType: LedChipType | null;
  /** The WLED sink's `ledCount`, unchecked. */
  wledLedCount: number | undefined;
}

/**
 * Of strip `stripId`, or with none named of the strip a layout with no strip named applies to: the
 * primary strip's chip and the first WLED device's count, as before strips were edited one by one.
 */
export function editedStripFacts(source: LedSetupSource, stripId?: string): EditedStripFacts {
  const wledCount = (strip: LedStrip | undefined) =>
    strip?.transport?.kind === "wled" ? strip.transport.sink.ledCount : undefined;
  if (stripId === undefined) {
    return {
      chipType: primaryStrip(source.strips)?.hardware.chipType ?? null,
      wledLedCount: wledCount(source.strips.find((strip) => strip.transport?.kind === "wled")),
    };
  }
  const strip = source.strips.find((candidate) => candidate.id === stripId);
  return { chipType: strip?.hardware.chipType ?? null, wledLedCount: wledCount(strip) };
}

/** The name in a `"<name>:<x>:<y>"` display id, cut as Rust's `select_named_monitor` cuts it. */
const nameIn = (displayId: string) => displayId.replace(/:[^:]*:[^:]*$/, "");

/**
 * Whether `saved` is the id 1.5.4 gave this display, with its physical position. An unplugged twin's id
 * can read the same, so only where the twin would have overlapped this display.
 */
function isOldIdOf({ label, x, y, width, height, scaleFactor }: DisplayInfo, saved: string): boolean {
  const overlaps = (at: number, size: number) => Math.abs(at - at / scaleFactor) < size / scaleFactor;
  return `${label}:${x}:${y}` === saved && overlaps(x, width) && overlaps(y, height);
}

/**
 * The saved display's id as it is now, saved again when it changed: 1.5.4's matched nothing on a scaled
 * screen, so macOS captured the main screen and this page opened on the first one. Windows and Linux
 * capture by the name, so there the only display with it is the saved one wherever it was moved to.
 * macOS names a display after its model, so by name a missing one's twin would take its place for good.
 */
function currentDisplayId(saved: string | undefined, displays: readonly DisplayInfo[]): string | null {
  if (!saved || displays.some((display) => display.id === saved)) return saved ?? null;
  const byName = detectOsName() !== "macOS";
  const same = displays.filter((display) =>
    byName ? nameIn(display.id) === nameIn(saved) : isOldIdOf(display, saved),
  );
  if (same.length !== 1) return saved;
  const { id } = same[0]!;
  console.info("[LumaSync] the saved display has a new id; keeping it chosen");
  void shellStore.save({ selectedDisplayId: id }).catch((error: unknown) => {
    console.error("[LumaSync] could not save the display's new id:", error);
  });
  return id;
}

let last: LedSetupSource | null = null;
let reading: Promise<LedSetupSource> | null = null;

/**
 * The last answer this session, so a return to LED Setup opens on it at once instead of on an empty
 * display list that fills in: "no displays", a 16:9 monitor reshaping to the real one, Test turning
 * on. Each visit still reads again, and a real change (a display plugged in) then applies.
 */
export function peekLedSetupSource(): LedSetupSource | null {
  return last;
}

export function readLedSetupSource(): Promise<LedSetupSource> {
  reading ??= Promise.all([listDisplays(), shellStore.load()])
    .then(([displays, shell]) => {
      last = {
        displays,
        selectedDisplayId: currentDisplayId(shell.selectedDisplayId, displays),
        strips: stripsOf(shell),
      };
      return last;
    })
    .finally(() => {
      reading = null;
    });
  return reading;
}

/** Test-only: forget an earlier case's answer. */
export function __resetLedSetupSourceForTests(): void {
  last = null;
  reading = null;
}
