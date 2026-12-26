import { useCallback, useEffect, useRef, useState } from "react";

import type { UsbBoard } from "@/shared/contracts/device";
import type { FoundLight, LightId } from "@/shared/contracts/lights";
import { useHeldFlag } from "@/shared/lib/useHeldFlag";

import { addAt, addFound, moveOnto, type AddOutcome, type AddProblem } from "./addLight";

/** The row an address is typed in, beside the ones of what was found. */
export const ADDRESS_ROW = "address";

export interface LightAdding {
  /** The row at work: its `foundId`, or {@link ADDRESS_ROW}. One at a time, across every page. */
  busy: string | null;
  /** What stopped the last try of a row. */
  problems: Readonly<Partial<Record<string, AddProblem>>>;
  /** `allowBoard`: a board nobody knows, which the user said is their strip. */
  add: (foundId: string, allowBoard?: UsbBoard) => Promise<AddOutcome | null>;
  /** Gives the light `id` what was found. */
  move: (id: LightId, foundId: string, allowBoard?: UsbBoard) => Promise<AddOutcome | null>;
  /** The device at a typed address, for a new light or for `light`, unless `asksFirst` keeps it in the list. */
  addAt: (address: string, light: LightId | null, asksFirst?: (found: FoundLight) => boolean) => Promise<AddOutcome | null>;
  forgetProblem: (row: string) => void;
  /** The user went to another page: what is being added does not pull them back. */
  stayHere: () => void;
}

/** Adding, for a page as a whole: two at once would open two ports for one press each. `onDone` opens the light it
 *  came to. */
export function useLightAdding(onDone: (id: LightId) => void): LightAdding {
  const [working, setWorking] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [problems, setProblems] = useState<LightAdding["problems"]>({});
  const running = useRef(false);
  const left = useRef(false);
  // Gone from the page is gone to another one.
  useEffect(
    () => () => {
      left.current = true;
    },
    [],
  );

  const forgetProblem = useCallback(
    (row: string) => setProblems((current) => (current[row] === undefined ? current : { ...current, [row]: undefined })),
    [],
  );
  const run = useCallback(
    async (row: string, attempt: () => Promise<AddOutcome>): Promise<AddOutcome | null> => {
      if (running.current) return null;
      running.current = true;
      left.current = false;
      setWorking(row);
      setShown(row);
      const outcome = await attempt();
      running.current = false;
      setWorking(null);
      setProblems((current) => ({ ...current, [row]: outcome.kind === "problem" ? outcome.problem : undefined }));
      if (!left.current && (outcome.kind === "added" || outcome.kind === "opened")) onDone(outcome.id);
      return outcome;
    },
    [onDone],
  );

  const held = useHeldFlag(working !== null);
  return {
    busy: held ? (working ?? shown) : null,
    problems,
    add: useCallback((...device) => run(device[0], () => addFound(...device)), [run]),
    move: useCallback((...given) => run(given[1], () => moveOnto(...given)), [run]),
    addAt: useCallback((address, light, asksFirst) => run(ADDRESS_ROW, () => addAt(address, light, asksFirst)), [run]),
    forgetProblem,
    stayHere: useCallback(() => {
      left.current = true;
    }, []),
  };
}
