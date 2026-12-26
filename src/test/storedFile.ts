// The settings file in memory, in place of the store's own.
import type { ShellState } from "@/shared/contracts/shell";

export const file = {
  state: {} as Partial<ShellState>,
  reads: 0,
  writes: 0,
  full: false,
  /** While there is one, a write waits for it. */
  writing: null as Promise<void> | null,
};

export function put(state: Partial<ShellState>): void {
  Object.assign(file, { state: JSON.parse(JSON.stringify(state)) as Partial<ShellState>, reads: 0, writes: 0, full: false, writing: null });
}

type Update = (current: ShellState) => Partial<ShellState> | null;

export const shellStore = {
  load: async () => {
    file.reads += 1;
    return structuredClone(file.state);
  },
  update: async (change: Update) => {
    await file.writing;
    const partial = change(structuredClone(file.state) as ShellState);
    if (partial === null) return file.state;
    if (file.full) throw new Error("disk full");
    file.writes += 1;
    file.state = JSON.parse(JSON.stringify({ ...file.state, ...partial })) as Partial<ShellState>;
    return file.state;
  },
  onSaved: () => () => {},
};
