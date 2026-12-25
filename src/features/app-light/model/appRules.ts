import { isSceneAvailable } from "@/features/scenes/model/sceneLibrary";
import type { AppLight, AppMatch, OpenApp, StoredAppRule } from "@/shared/contracts/appLight";
import { LIGHTING_MODE_KIND, type LightingModeKind } from "@/shared/contracts/mode";
import type { StoredScene } from "@/shared/contracts/scenes";

/**
 * The list as it is stored, with what this build cannot read left where it is: an edit writes it back.
 * `StoredAppRule` only for those {@link isRule} lets through.
 */
export type StoredRules = readonly unknown[];

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object";
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function isMatch(value: unknown): value is AppMatch {
  if (!isRecord(value)) return false;
  return isText(value.appId) || isText(value.package) || (isText(value.file) && typeof value.folder === "string");
}

/** As Rust reads an entry (`saved.rs`), its light aside: one without is shown, for another to be picked. */
function isRule(entry: unknown): entry is StoredAppRule {
  return isRecord(entry) && typeof entry.id === "string" && entry.id !== "" && isMatch(entry.match);
}

/** The name it was added under. Without one it has a light all the same, so it is shown by what it is known by. */
export function ruleName({ name, match }: StoredAppRule): string {
  if (isText(name)) return name;
  if ("appId" in match) return match.appId;
  return "package" in match ? match.package : match.file;
}

/** The entries the list shows. The second of two with one id is not one: nothing could address it. */
export function shownRules(stored: StoredRules): StoredAppRule[] {
  const seen = new Set<string>();
  return stored.filter(isRule).filter(({ id }) => !seen.has(id) && Boolean(seen.add(id)));
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The same app: known in the same way, without regard to case, as Rust compares them (`key.rs`). */
export function isSameApp(a: AppMatch, b: AppMatch): boolean {
  if ("appId" in a) return "appId" in b && same(a.appId, b.appId);
  if ("package" in a) return "package" in b && same(a.package, b.package);
  return "file" in b && same(a.file, b.file) && same(a.folder, b.folder);
}

/** The open apps that are not in the list yet, in the order they came. */
export function appsToAdd(open: readonly OpenApp[], rules: readonly StoredAppRule[]): OpenApp[] {
  return open.filter((app) => !rules.some((rule) => isSameApp(rule.match, app.match)));
}

// Edits are pure, so a write can replay them on the list as it is stored by then.

export function withRule(stored: StoredRules, rule: StoredAppRule): StoredRules {
  const listed = shownRules(stored).some((entry) => isSameApp(entry.match, rule.match));
  return listed ? stored : [...stored, rule];
}

export function withoutRule(stored: StoredRules, id: string): StoredRules {
  return stored.filter((entry) => !isRule(entry) || entry.id !== id);
}

/** Back where it stood, after the one it followed: the list may have changed since. */
export function withRuleBack(stored: StoredRules, rule: StoredAppRule, after: string | null): StoredRules {
  if (shownRules(stored).some((entry) => entry.id === rule.id || isSameApp(entry.match, rule.match))) return stored;
  const before = after === null ? -1 : stored.findIndex((entry) => isRule(entry) && entry.id === after);
  const at = after !== null && before === -1 ? stored.length : before + 1;
  return [...stored.slice(0, at), rule, ...stored.slice(at)];
}

export function withRuleLight(stored: StoredRules, id: string, light: AppLight): StoredRules {
  return stored.map((entry) => {
    if (!isRule(entry) || entry.id !== id) return entry;
    return { id: entry.id, match: entry.match, name: entry.name, ...light };
  });
}

/** `null` where none is set, or in a shape this build does not know. */
export function readLight(stored: unknown): AppLight | null {
  if (!isRecord(stored)) return null;
  if (typeof stored.sceneId === "string") return { sceneId: stored.sceneId };
  return typeof stored.kind === "string" ? ({ kind: stored.kind } as AppLight) : null;
}

/** What a stored light comes to. Nothing starts for the last two until another is picked. */
export type LightFound =
  | { is: "mode"; kind: LightingModeKind }
  | { is: "scene"; scene: StoredScene }
  | { is: "gone" }
  /** Set by a newer build: a scene or a kind this one cannot play. */
  | { is: "newer"; scene?: StoredScene };

const KINDS: ReadonlySet<unknown> = new Set(Object.values(LIGHTING_MODE_KIND));

export function findLight(light: AppLight | null, scenes: readonly StoredScene[]): LightFound {
  if (light === null) return { is: "newer" };
  if (!("sceneId" in light)) return KINDS.has(light.kind) ? { is: "mode", kind: light.kind } : { is: "newer" };
  const scene = scenes.find(({ id }) => id === light.sceneId);
  if (!scene) return { is: "gone" };
  return isSceneAvailable(scene) ? { is: "scene", scene } : { is: "newer", scene };
}
