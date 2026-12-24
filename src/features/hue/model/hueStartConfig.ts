// Shell-state → Hue start config projection.

import {
  HUE_CREDENTIAL_BACKENDS,
  type HueCredentialBackend,
} from "@/shared/contracts/hue";

/** Bridge, credential and area selection required to open an entertainment stream. */
export interface HueStartConfig {
  bridgeIp: string;
  username: string;
  clientKey: string;
  areaId: string;
}

interface SavedPairing {
  lastHueBridge?: { ip: string };
  hueAppKey?: string;
  hueClientKey?: string;
  credentialStorageBackend?: HueCredentialBackend;
  lastHueAreaId?: string;
}

/** A bridge and its key are saved, with or without an area. An empty app key is the keychain signal,
 *  so it can no longer stand in for "never paired" — the backend field has to answer that instead. */
export function isHuePaired(state: SavedPairing): boolean {
  if (!state.lastHueBridge?.ip?.trim()) return false;
  return Boolean(state.hueAppKey?.trim()) || state.credentialStorageBackend === HUE_CREDENTIAL_BACKENDS.KEYCHAIN;
}

/** Returns `null` unless bridge, area and a pairing are all present. */
export function toHueStartConfig(state: SavedPairing): HueStartConfig | null {
  const bridgeIp = state.lastHueBridge?.ip?.trim();
  const username = state.hueAppKey?.trim() ?? "";
  const clientKey = state.hueClientKey?.trim() ?? "";
  const areaId = state.lastHueAreaId?.trim();
  if (!bridgeIp || !areaId || !isHuePaired(state)) return null;
  return { bridgeIp, username, clientKey, areaId };
}

/** Stored blindly, a fresh object restarts every effect keyed on the config. */
export function isSameHueStartConfig(
  a: HueStartConfig | null,
  b: HueStartConfig | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.bridgeIp === b.bridgeIp &&
    a.username === b.username &&
    a.clientKey === b.clientKey &&
    a.areaId === b.areaId
  );
}
