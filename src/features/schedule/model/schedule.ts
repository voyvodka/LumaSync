import type { ScheduleDay, ScheduledLight, StoredScheduleEntry } from "@/shared/contracts/lightSchedule";

/**
 * The list as it is stored, with what this build cannot read left where it is: an edit writes it back.
 * `StoredScheduleEntry` only for those {@link isEntry} lets through.
 */
export type StoredSchedule = readonly unknown[];

export const EVERY_DAY: readonly ScheduleDay[] = [1, 2, 3, 4, 5, 6, 7];

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object";
const isDay = (value: unknown): value is ScheduleDay => EVERY_DAY.includes(value as ScheduleDay);

export const isTime = (value: unknown): value is string => typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

/** As Rust reads an entry (`saved.rs`), its light aside: one without is shown, for another to be picked. */
function isEntry(entry: unknown): entry is StoredScheduleEntry {
  return (
    isRecord(entry) &&
    typeof entry.id === "string" &&
    entry.id !== "" &&
    typeof entry.on === "boolean" &&
    isTime(entry.time) &&
    Array.isArray(entry.days) &&
    entry.days.length > 0 &&
    entry.days.every(isDay) &&
    (entry.lights === undefined || (Array.isArray(entry.lights) && entry.lights.every((id) => typeof id === "string")))
  );
}

/** The entries the list shows. The second of two with one id is not one: nothing could address it. */
export function shownEntries(stored: StoredSchedule): StoredScheduleEntry[] {
  const seen = new Set<string>();
  return stored.filter(isEntry).filter(({ id }) => !seen.has(id) && Boolean(seen.add(id)));
}

// Edits are pure, so a write can replay them on the list as it is stored by then.

const withChange = (stored: StoredSchedule, id: string, change: (entry: StoredScheduleEntry) => StoredScheduleEntry): StoredSchedule =>
  stored.map((entry) => (isEntry(entry) && entry.id === id ? change(entry) : entry));

export function withoutEntry(stored: StoredSchedule, id: string): StoredSchedule {
  return stored.filter((entry) => !isEntry(entry) || entry.id !== id);
}

/** Back where it stood, after the one it followed: the list may have changed since. */
export function withEntryBack(stored: StoredSchedule, back: StoredScheduleEntry, after: string | null): StoredSchedule {
  if (shownEntries(stored).some(({ id }) => id === back.id)) return stored;
  const before = after === null ? -1 : stored.findIndex((entry) => isEntry(entry) && entry.id === after);
  const at = after !== null && before === -1 ? stored.length : before + 1;
  return [...stored.slice(0, at), back, ...stored.slice(at)];
}

export type EntryEdit = Partial<Pick<StoredScheduleEntry, "on" | "time" | "days">>;

export function withEdit(stored: StoredSchedule, id: string, edit: EntryEdit): StoredSchedule {
  return withChange(stored, id, (entry) => ({ ...entry, ...edit }));
}

/** `null`: every light. */
export function withLights(stored: StoredSchedule, id: string, lights: string[] | null): StoredSchedule {
  return withChange(stored, id, ({ lights: _, ...entry }) => (lights === null ? entry : { ...entry, lights }));
}

/** `lights` as in {@link withLights}. */
export function withLight(stored: StoredSchedule, id: string, light: ScheduledLight, lights: string[] | null): StoredSchedule {
  return withChange(stored, id, ({ on, time, days }) => ({ id, on, time, days, ...(lights ? { lights } : {}), ...light }));
}

/** `day` in or out of the list, in the order of the week. The last one stays: an entry has a day. */
export function toggledDay(days: readonly ScheduleDay[], day: ScheduleDay): ScheduleDay[] {
  const next = EVERY_DAY.filter((other) => (other === day ? !days.includes(day) : days.includes(other)));
  return next.length > 0 ? next : [...days];
}

export type DaysSaid = "everyDay" | "weekdays" | "weekend" | null;

/** The one name for these days, where they have one. */
export function daysSaid(days: readonly ScheduleDay[]): DaysSaid {
  const has = (day: ScheduleDay) => days.includes(day);
  if (EVERY_DAY.every(has)) return "everyDay";
  const weekend = has(6) && has(7);
  const count = new Set(days).size;
  if (count === 5 && !has(6) && !has(7)) return "weekdays";
  return count === 2 && weekend ? "weekend" : null;
}

/** 1 January 2024 was a Monday. */
export function dayName(day: ScheduleDay, language: string, width: "short" | "long"): string {
  return new Intl.DateTimeFormat(language, { weekday: width, timeZone: "UTC" }).format(Date.UTC(2024, 0, day));
}
