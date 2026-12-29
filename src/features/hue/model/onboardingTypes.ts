import type { TranslationKey } from "@/features/i18n/catalogue";

import {
  HUE_CREDENTIAL_STATUS,
  type HueCredentialStatus,
  type HueForgetStatus,
  type HueIdentifyStatus,
} from "@/shared/contracts/hue";
import type {
  HueAreaChannelInfo,
  HueBridgeSummary,
  HueEntertainmentAreaSummary,
  HuePairingCredentials,
} from "../hueOnboardingApi";
import type {
  HueOnboardingStatus,
  HueRuntimeStatusReadFailure,
  HueRuntimeStatusView,
} from "./onboardingStatusCodes";

export interface HueAreaReadiness {
  ready: boolean;
  reasons: string[];
  code: string;
  message: string;
  details: string | null;
}

export interface HueAreaRow extends HueEntertainmentAreaSummary {
  roomLabel: string;
  sortRoomKey: string;
  sortNameKey: string;
  readiness: HueAreaReadiness | null;
}

export interface HueAreaGroup {
  roomName: string;
  areas: HueAreaRow[];
}

/** What a command on an area says besides its own outcome. */
export interface HueAreaAnswer {
  code: string;
  message: string;
  details: string | null;
  /** `null` ⇒ the list was not read. */
  areas: HueEntertainmentAreaSummary[] | null;
}

/** One settled channel read. */
export interface HueAreaChannelsRead {
  /** The area that was asked for: another may be chosen by the time it is answered. */
  areaId: string;
  status: string;
  channels: HueAreaChannelInfo[];
  /** The list is the bridge's own. False unless the runtime was idle on both
   *  sides of the read — otherwise `get_hue_area_channels` may have answered
   *  from the running stream, whose channels carry our placements. */
  fromBridge: boolean;
}

export interface UseHueOnboardingResult {
  bridges: HueBridgeSummary[];
  selectedBridgeId: string | null;
  selectedBridge: HueBridgeSummary | null;
  manualIp: string;
  manualIpError: TranslationKey | null;
  credentialState: HueCredentialStatus;
  /** True when the bridge is registered but cannot be reached (network error, not auth error). */
  bridgeUnreachable: boolean;
  credentials: HuePairingCredentials | null;
  areaGroups: HueAreaGroup[];
  /** The bridge on show has said which areas it has: an empty list is none, not an unread one. */
  areasRead: boolean;
  selectedAreaId: string | null;
  selectedArea: HueAreaRow | null;
  canStartHue: boolean;
  isReadinessStale: boolean;
  isDiscovering: boolean;
  isPairing: boolean;
  isLoadingAreas: boolean;
  isCheckingReadiness: boolean;
  isValidatingCredential: boolean;
  status: HueOnboardingStatus | null;
  runtimeStatus: HueRuntimeStatusView | null;
  /** The latest status read rejected; `runtimeStatus` is the last good one. */
  runtimeStatusReadFailure: HueRuntimeStatusReadFailure | null;
  /** Channels for the currently selected area (empty while loading or no area selected). */
  areaChannels: HueAreaChannelInfo[];
  isLoadingChannels: boolean;
  /** The area `areaChannels` was read from, `null` before the chosen one has answered. */
  channelsAreaId: string | null;
  /** Last channel-fetch code, `null` before the first answer. */
  channelsStatus: string | null;
  /** `areaChannels` was read from the bridge with the runtime idle, so its
   *  positions are the bridge's rather than our own placements. */
  channelsFromBridge: boolean;
  refreshChannels: () => Promise<HueAreaChannelsRead | null>;
  /** `localOnly`: a search nobody pressed for. It asks no server and says nothing of how it went. */
  discover: (options?: { localOnly?: boolean }) => Promise<void>;
  selectBridge: (bridgeId: string | null) => void;
  /** Forgets the selected bridge: Hue leaves the lighting and the saved
   *  outputs, the saved pairing and its key pair are removed. `null` when no
   *  bridge is selected. */
  forgetBridge: () => Promise<HueForgetStatus | null>;
  setManualIp: (value: string) => void;
  /** Asks `address`, or what was typed into the address row. The bridge that answers there, or `null`. */
  submitManualIp: (address?: string) => Promise<HueBridgeSummary | null>;
  /** Asks the selected bridge again whether the saved key works — the way
   *  back from the offline card once the bridge is reachable. */
  recheckBridge: () => Promise<void>;
  /** Pairs the selected bridge, or selects `bridgeId` first. Keeps re-asking
   *  while the bridge waits for its link button, for a bounded window. */
  pair: (bridgeId?: string) => Promise<void>;
  refreshAreas: () => Promise<void>;
  /** The list and the state of the key as a change to an area was answered. */
  takeAreaAnswer: (answer: HueAreaAnswer) => void;
  selectArea: (areaId: string | null) => void;
  revalidateArea: () => Promise<void>;
  /** Reads the runtime's state afresh, after a change this window made to it. */
  refreshRuntimeStatus: () => Promise<void>;
  /** Light id → the Hue app's name, read once per area; see `useHueLightNames`. */
  lightNames: Readonly<Record<string, string>>;
  /** Blink these lights once. Refused by the bridge side while streaming. */
  identifyLights: (lightIds: string[]) => Promise<HueIdentifyStatus>;
}

/** `clientKey` is DTLS pre-shared key material: never put it in a status
 * `details` string, a log line, or any value that reaches the UI. */
export interface HueOnboardingState {
  bridges: HueBridgeSummary[];
  selectedBridgeId: string | null;
  manualIp: string;
  manualIpError: TranslationKey | null;
  credentialState: HueCredentialStatus;
  /** The bridge gave no answer, to this window's own check or to the health monitor's probe, whichever
   *  asked last. Cleared by an answer or by showing another bridge. */
  bridgeUnreachable: boolean;
  credentials: HuePairingCredentials | null;
  areaGroups: HueAreaGroup[];
  areasRead: boolean;
  selectedAreaId: string | null;
  isDiscovering: boolean;
  isPairing: boolean;
  isLoadingAreas: boolean;
  isCheckingReadiness: boolean;
  isValidatingCredential: boolean;
  status: HueOnboardingStatus | null;
}

export const DEFAULT_STATE: HueOnboardingState = {
  bridges: [],
  selectedBridgeId: null,
  manualIp: "",
  manualIpError: null,
  credentialState: HUE_CREDENTIAL_STATUS.UNKNOWN,
  bridgeUnreachable: false,
  credentials: null,
  areaGroups: [],
  areasRead: false,
  selectedAreaId: null,
  isDiscovering: false,
  isPairing: false,
  isLoadingAreas: false,
  isCheckingReadiness: false,
  isValidatingCredential: false,
  status: null,
};
