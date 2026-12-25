import { useEffect } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import { HUE_STATUS } from "@/shared/contracts/hue";
import type { ShellState } from "@/shared/contracts/shell";
import { parseCommandError } from "@/shared/contracts/status";
import { createStore, useStoreSelector } from "@/shared/lib/store";

import { listHueEntertainmentAreas } from "../hueOnboardingApi";
import { isHuePaired } from "../model/hueStartConfig";

/** A paired bridge with no area chosen: Hue is there and cannot light. `create` once the bridge has said
 *  that it has none; until it answers, `choose` is true either way. */
export type MissingHueArea = "create" | "choose";

const missing = createStore<MissingHueArea | null>(null);
const all = (value: MissingHueArea | null) => value;

/** What compact, the guide and the room say is missing; `null` while nothing is. */
export function useMissingHueArea(): MissingHueArea | null {
  return useStoreSelector(missing, all);
}

/** The Hue page has read the list: how many areas there are to choose from. */
export function noteHueAreas(count: number): void {
  if (missing.get() !== null) missing.set(count === 0 ? "create" : "choose");
}

const FOLLOWED = ["lastHueAreaId", "lastHueBridge", "credentialStorageBackend", "hueAppKey"] as const satisfies readonly (keyof ShellState)[];

/** Mounted once, by the shell. The bridge is asked only while a pairing stands without an area. */
export function useFollowMissingHueArea(): void {
  useEffect(() => {
    let turn = 0;
    const look = async () => {
      const mine = ++turn;
      try {
        const state = await shellStore.load();
        if (mine !== turn) return;
        const ip = state.lastHueBridge?.ip;
        if (!ip || state.lastHueAreaId || !isHuePaired(state)) return missing.set(null);
        if (missing.get() === null) missing.set("choose");
        const { status } = await listHueEntertainmentAreas(ip, state.hueAppKey ?? "");
        if (mine !== turn) return;
        if (status.code === HUE_STATUS.AREA_LIST_EMPTY) noteHueAreas(0);
        else if (status.code === HUE_STATUS.AREA_LIST_OK) noteHueAreas(1);
      } catch (error) {
        console.warn(`[LumaSync] Hue areas not looked for: ${parseCommandError(error).message}`);
      }
    };
    void look();
    const stopSaves = shellStore.onSaved((saved) => {
      if (FOLLOWED.some((key) => key in saved)) void look();
    });
    return () => {
      turn += 1;
      stopSaves();
    };
  }, []);
}

/** Test-only. */
export function __setMissingHueAreaForTests(value: MissingHueArea | null): void {
  missing.set(value);
}
