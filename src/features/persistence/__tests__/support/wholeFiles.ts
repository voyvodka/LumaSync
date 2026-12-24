/** Whole settings files, one per kind of user, as the named build's own `saveShellState` wrote
 *  them. A test that fails on one is a lost setting, not a file to edit. */
import type { ShellState } from "@/shared/contracts/shell";

export type StoredState = ShellState & Record<string, unknown>;

const files = import.meta.glob<{ "shell-state": StoredState }>("../fixtures/*/*.json", { eager: true, import: "default" });

export const WHOLE_FILES: [name: string, state: StoredState][] = Object.entries(files).map(([path, file]) => [
  path.replace(/^.*fixtures\/|\.json$/g, ""),
  file["shell-state"],
]);

export function wholeFile(name: string): StoredState {
  const found = WHOLE_FILES.find(([known]) => known === name);
  if (!found) throw new Error(`no fixture ${name}`);
  return structuredClone(found[1]);
}
