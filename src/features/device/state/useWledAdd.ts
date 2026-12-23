import { useEffect, useState } from "react";

import { WLED_STATUS, type WledCommandStatus, type WledDeviceInfo } from "@/shared/contracts/device";
import { useHeldFlag, useHeldValue } from "@/shared/lib/useHeldFlag";

import { useWledConnect, type WledConnectDeps } from "./useWledConnect";

interface WledAddOptions {
  /** Records a bound device: the saved strip, and the switch away from the other outputs. */
  onBound: (device: WledDeviceInfo) => Promise<void>;
  /** The device at `ip` is bound and recorded. */
  onAdded: (ip: string) => void;
  /** Told when an add starts and ends, so the page can hold its other Adds. */
  onBusyChange?: (busy: boolean) => void;
  deps?: WledConnectDeps;
}

/** One row's Add of a WLED device: busy while it runs, and the answer that stopped it. */
export function useWledAdd({ onBound, onAdded, onBusyChange, deps }: WledAddOptions) {
  const [failure, setFailure] = useState<WledCommandStatus | null>(null);
  const wled = useWledConnect(deps);
  const connecting = wled.connecting !== null;
  const adding = useHeldFlag(connecting);
  useEffect(() => {
    onBusyChange?.(connecting);
    // A row that goes mid-add must not hold the page's other Adds.
    return () => onBusyChange?.(false);
  }, [connecting, onBusyChange]);
  const shownFailure = useHeldValue(failure, adding);

  const add = async (ip: string) => {
    const status = await wled.connect(ip, onBound);
    if (status.code === WLED_STATUS.CONNECT_OK) {
      setFailure(null);
      onAdded(ip);
    } else setFailure(status);
  };

  return { adding, failure: shownFailure, add, clearFailure: () => setFailure(null) };
}
