import { useCallback, useEffect, useState } from "react";

import type { UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";
import { useLightSearch } from "@/features/lights/state/useLightSearch";
import { useWindowVisible } from "@/features/shell/windowVisibility";
import { LIGHT_SEARCH_STATE } from "@/shared/contracts/lights";
import { detectOsName } from "@/shared/lib/issueReport";
import { useHeldFlag } from "@/shared/lib/useHeldFlag";
import { useSessionState } from "@/shared/lib/useSessionState";
import { useStableCallback } from "@/shared/lib/useStableCallback";

/** Between two looks for a bridge: each listens for two seconds. */
const LOOK_EVERY_MS = 10_000;

interface NetworkSearchInput {
  active: boolean;
  /** Bridges are looked for too. */
  hue: Pick<UseHueOnboardingResult, "discover"> | null;
  /** A light on the network is there already, so the system has had its question. */
  knowsNetwork: boolean;
}

export interface NetworkSearch {
  /** macOS asks the user about the home network, so there it waits for a press. */
  waits: boolean;
  begin: () => void;
  /** The first round is still out: nothing can be said to be missing yet. */
  isFirstRound: boolean;
  /** `failed`: it can be tried again. `unsupported`: not on this computer. */
  trouble: "failed" | "unsupported" | null;
  again: () => void;
}

/** Looks for lights and bridges in the home network while the list is on screen. It asks no server. */
export function useNetworkSearch({ active, hue, knowsNetwork }: NetworkSearchInput): NetworkSearch {
  const [begun, setBegun] = useSessionState("setup.networkBegun", () => detectOsName() !== "macOS");
  const may = begun || knowsNetwork;
  const lights = useLightSearch(active && may);
  const [bridgesLooked, setBridgesLooked] = useState(hue === null);

  const withBridges = hue !== null;
  const lookForBridges = useStableCallback(async () => {
    await hue?.discover({ localOnly: true });
    setBridgesLooked(true);
  });
  const looking = useWindowVisible() && active && may && withBridges;
  useEffect(() => {
    if (!looking) return;
    let over = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const round = async () => {
      await lookForBridges();
      if (!over) timer = setTimeout(() => void round(), LOOK_EVERY_MS);
    };
    void round();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [looking, lookForBridges]);

  const { state } = lights;
  const lightsOut = state === LIGHT_SEARCH_STATE.IDLE || state === LIGHT_SEARCH_STATE.SEARCHING;
  const isFirstRound = useHeldFlag(may && (lightsOut || !bridgesLooked));
  return {
    waits: !may,
    begin: useCallback(() => setBegun(true), [setBegun]),
    isFirstRound,
    trouble: state === LIGHT_SEARCH_STATE.FAILED ? "failed" : state === LIGHT_SEARCH_STATE.UNSUPPORTED ? "unsupported" : null,
    again: lights.again,
  };
}
