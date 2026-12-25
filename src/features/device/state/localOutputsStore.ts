import type { LocalOutputsSnapshot } from "@/shared/contracts/device";
import {
  createRevisionedStore,
  useRevisioned,
  type Held,
  type RevisionedDeps,
  type RevisionedStore,
} from "@/shared/lib/revisionedStore";

import { listenLocalOutputsChanged } from "../deviceEventsApi";
import { getLocalOutputs } from "../localOutputsApi";

export type LocalOutputsState = Held<LocalOutputsSnapshot>;
export type LocalOutputs = RevisionedStore<LocalOutputsSnapshot>;

/** Rust's local-output registry as the main window holds it. */
export function createLocalOutputs(deps: RevisionedDeps<LocalOutputsSnapshot>): LocalOutputs {
  return createRevisionedStore("the local outputs", deps);
}

export const localOutputs = createLocalOutputs({ read: getLocalOutputs, listen: listenLocalOutputsChanged });

/** A slice of the registry; mounting it keeps the store following Rust. */
export function useLocalOutputs<S>(
  selector: (state: LocalOutputsState) => S,
  isEqual?: (a: S, b: S) => boolean,
): S {
  return useRevisioned(localOutputs, selector, isEqual);
}
