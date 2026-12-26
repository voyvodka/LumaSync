import { useCallback, useEffect, useRef } from "react";

import type { ApplyOutputsResult } from "@/shared/contracts/lightingRuntime";
import { LIGHTING_OUTPUTS_STATUS } from "@/shared/contracts/lightingRuntime";
import type { LightId } from "@/shared/contracts/lights";
import { useExpiringNotice } from "@/shared/lib/useExpiringNotice";

import { switchedOffBeside } from "../model/switchedOff";
import { lightAdded } from "./lightAdded";
import { lightsStore } from "./lightsStore";

/** Same length as the other notices a press of the user's raises. */
const SWITCH_NOTICE_MS = 8_000;

/** What a choice says of the lights it names; the others keep their switch. */
export type LightChoice = Readonly<Record<LightId, boolean>>;

export interface LightSwitches {
  switchLights: (choice: LightChoice) => Promise<void>;
  /** The WLED device that the last choice, or a light that was added, switched off, since it took its place. */
  switchedOff: { id: LightId } | null;
  /** The last choice could not be saved, so nothing was switched. */
  notSaved: boolean;
}

const rows = () => lightsStore.store.get().snapshot?.lights ?? [];

/** Lights switched by their ids, and what the user has to be told of it beyond the switches themselves. */
export function useLightSwitches(choose: (lights: LightChoice) => Promise<ApplyOutputsResult | null>): LightSwitches {
  const { notice: switchedOff, set: setSwitchedOff } = useExpiringNotice<{ id: LightId }>(SWITCH_NOTICE_MS);
  const { notice: notSaved, set: setNotSaved } = useExpiringNotice<true>(SWITCH_NOTICE_MS);
  const newest = useRef(0);

  const switchLights = useCallback(
    async (choice: LightChoice) => {
      const press = ++newest.current;
      const before = rows();
      setSwitchedOff(null);
      setNotSaved(null);
      // The switches are saved first and the answer comes last: a mode with nothing else to run on waits for
      // the strip to open.
      let told = false;
      const look = () => {
        const other = told || press !== newest.current ? null : switchedOffBeside(choice, before, rows());
        if (other === null) return;
        told = true;
        setSwitchedOff({ id: other });
      };
      const stop = lightsStore.store.subscribe(look);
      try {
        const answer = await choose(choice);
        await lightsStore.refresh();
        look();
        const refused =
          answer === null ||
          answer.status.code === LIGHTING_OUTPUTS_STATUS.OUTPUTS_REFUSED ||
          answer.status.code === LIGHTING_OUTPUTS_STATUS.OUTPUTS_INVALID_REQUEST;
        // A strip that would not open refuses too, and is switched on all the same: the list tells.
        const unchanged = rows().some(({ id, on }) => choice[id] !== undefined && choice[id] !== on);
        if (refused && unchanged && press === newest.current) setNotSaved(true);
      } finally {
        stop();
      }
    },
    [choose, setNotSaved, setSwitchedOff],
  );

  // A light that is added comes on by itself, by the same rule.
  useEffect(
    () =>
      lightAdded.subscribe(({ id, before }) => {
        newest.current += 1;
        setNotSaved(null);
        const other = switchedOffBeside({ [id]: true }, before, rows());
        setSwitchedOff(other === null ? null : { id: other });
      }),
    [setNotSaved, setSwitchedOff],
  );

  return { switchLights, switchedOff, notSaved: notSaved !== null };
}
