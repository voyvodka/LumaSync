import { useCallback, useEffect, useRef, useState } from "react";

import type { UsbBoard } from "@/shared/contracts/device";
import type { LightId } from "@/shared/contracts/lights";
import { useHeldFlag } from "@/shared/lib/useHeldFlag";

import { addAt, addFound, moveOnto, type AddOutcome, type AddProblem } from "./addLight";

type Said = Parameters<typeof addFound>[2];

/** The row an address is typed in, beside the ones of what was found. */
export const ADDRESS_ROW = "address";

export interface LightAdding {
  /** The row at work: its `foundId`, or {@link ADDRESS_ROW}. One at a time, across every page. */
  busy: string | null;
  /** What stopped the last try of a row. */
  problems: Readonly<Partial<Record<string, AddProblem>>>;
  /** `allowBoard`: a board nobody knows, which the user said is their strip. `said`: the user's word for what the
   *  device cannot say. */
  add: (foundId: string, allowBoard?: UsbBoard, said?: Said) => Promise<AddOutcome | null>;
  /** Gives the light `id` what was found. */
  move: (id: LightId, foundId: string, allowBoard?: UsbBoard) => Promise<AddOutcome | null>;
  /** The device at a typed address, for a new light or for `light`. */
  addAt: (...asked: Parameters<typeof addAt>) => Promise<AddOutcome | null>;
  /** The user saw a light that cannot say it is lit. */
  done: (id: LightId) => void;
  forgetProblem: (row: string) => void;
  /** The user went to another page: what is being added does not pull them back. */
  stayHere: () => void;
}

/** Adding, for a page as a whole: two at once would open two ports for one press each. `onDone` hears the light it came to, and
 *  whether that was one already. */
export function useLightAdding(onDone: (id: LightId, wasThere?: boolean) => void): LightAdding {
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
      const isSeen = outcome.kind === "opened" || (outcome.kind === "added" && !outcome.unsure);
      if (!left.current && isSeen) onDone(outcome.id, outcome.kind === "opened");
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
    addAt: useCallback((...asked) => run(ADDRESS_ROW, () => addAt(...asked)), [run]),
    done: onDone,
    forgetProblem,
    stayHere: useCallback(() => {
      left.current = true;
    }, []),
  };
}
