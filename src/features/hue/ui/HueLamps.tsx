import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type { HueAreaChannelInfo } from "@/features/hue/hueOnboardingApi";
import { type LampPlace, lampPlaceOf } from "@/features/hue/model/lampPlace";
import { useBriefResult } from "@/features/hue/state/useBriefResult";
import type { TranslationKey } from "@/features/i18n/catalogue";
import { lampsOf } from "@/features/light-area/model/lampParts";
import type { LampLooks } from "@/features/light-area/state/useLampLooks";
import { HueLampLook } from "@/features/looks/ui/HueLampLook";
import { resolveChannelPlacement, seedChannelPlacements } from "@/features/room-map/model/hueChannelSeeding";
import {
  HUE_AREA_CHANNELS_STATUS,
  HUE_IDENTIFY_SIGNAL_MS,
  HUE_IDENTIFY_STATUS,
  HUE_RUNTIME_STATUS,
  type HueChannelPlacementOverride,
  type HueIdentifyStatus,
} from "@/shared/contracts/hue";
import type { HueChannelPlacement, HueZone } from "@/shared/contracts/roomMap";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowButton, RowNote } from "@/shared/ui/SettingRow/SettingRow";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";
import styles from "./HuePage.module.css";

interface HueLampsProps {
  lampLooks: LampLooks;
  areaId: string | null;
  /** Hue can be lit: with its lamps off or away there is nothing to set by. */
  canLight: boolean;
  channels: HueAreaChannelInfo[];
  isLoading: boolean;
  /** Last fetch's status code, `null` before the first answer. An empty area and
   *  a bridge that never replied both arrive as an empty list. */
  channelsStatus: string | null;
  /** The room's lamps, of this area. */
  placements: HueChannelPlacement[];
  /** The bridge's arrangement as last known, where its list has the room's places over it. */
  syncedPositions: readonly HueChannelPlacementOverride[] | undefined;
  zones: readonly HueZone[];
  onPositionChange: (updated: HueChannelPlacement[]) => Promise<void>;
  persistError: boolean;
  /** Light id → the Hue app's name. A light missing here goes by its number. */
  lightNames: Readonly<Record<string, string>>;
  /** Blinks a lamp, while Hue streams too. */
  onIdentify: (lightIds: string[]) => Promise<HueIdentifyStatus>;
  /** Reads the lamps again. */
  onRefresh: () => void;
  /** The bridge rejected our key; start the existing re-pair flow. */
  onRepair: () => void;
  /** Opens the room with the lamp of this channel picked. */
  onShowInRoom?: (channelId: number) => void;
}

/** Names shown before the rest collapse into "+n". */
const NAMES_SHOWN = 2;
/** Long enough to read what kept a lamp from blinking. */
const FAILED_DISMISS_MS = 8000;

/** What there is instead of lamps. Three facts arrive as the same empty list, and one line for all of them made a
 *  dropped bridge look like an empty area. */
function lineOf({ channels, isLoading, channelsStatus }: Pick<HueLampsProps, "channels" | "isLoading" | "channelsStatus">): TranslationKey | null {
  const isAway = channelsStatus === HUE_AREA_CHANNELS_STATUS.UNREACHABLE;
  if (channels.length > 0) return isAway ? "hue:channelMap.state.stale" : null;
  if (channelsStatus === null) return isLoading ? "hue:areaEdit.reading" : null;
  if (channelsStatus === HUE_AREA_CHANNELS_STATUS.EMPTY) return "hue:channelMap.state.empty";
  return isAway ? "hue:channelMap.state.unreachable" : "hue:channelMap.state.failed";
}

const PLACE_WORD = {
  room: "hue:look.fromRoom",
  bridge: "hue:look.fromBridge",
  byHand: "hue:look.byHand",
} as const satisfies Record<LampPlace, TranslationKey>;

const IDENTIFY_FAILURE: Readonly<Record<string, TranslationKey>> = {
  [HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED]: "hue:credential.repairHint",
  [HUE_IDENTIFY_STATUS.BLOCKED_STREAMING]: "hue:channelMap.identifyBlocked",
  [HUE_IDENTIFY_STATUS.PARTIAL]: "hue:channelMap.identifyPartial",
};

/** The area's lamps, a row for each: its colour now, where that is from, and the ways to set it and to find it. */
export function HueLamps({
  lampLooks,
  areaId,
  canLight,
  channels,
  isLoading,
  channelsStatus,
  placements,
  syncedPositions,
  zones,
  onPositionChange,
  persistError,
  lightNames,
  onIdentify,
  onRefresh,
  onRepair,
  onShowInRoom,
}: HueLampsProps) {
  const { t } = useTranslation();
  const { areas, families, setOnScreen } = lampLooks;
  const [blinking, setBlinking] = useState<number | null>(null);
  const [failure, showFailure] = useBriefResult<string>();
  const isAway = channelsStatus === HUE_AREA_CHANNELS_STATUS.UNREACHABLE;
  const lamps = useMemo(
    () =>
      lampsOf(channels).map((parts) => ({
        first: parts[0],
        channelIds: parts.map(({ channelId }) => channelId),
        parts: parts.map((channel) => ({ channel, light: resolveChannelPlacement(channel, placements, zones) })),
      })),
    [channels, placements, zones],
  );

  const nameOf = ({ first, channelIds }: (typeof lamps)[number]): string => {
    const named = first.lightIds.flatMap((id) => lightNames[id] ?? []);
    // The bridge's own numbers, as they are: `#0` is a lamp too.
    if (named.length === 0) return channelIds.map((id) => `#${id}`).join(", ");
    const names = named.slice(0, NAMES_SHOWN).join(", ");
    const count = first.lightIds.length - Math.min(named.length, NAMES_SHOWN);
    return count > 0 ? t("hue:channelMap.moreLights", { names, count }) : names;
  };

  const set = async (channelId: number) => {
    // Where a light looks is kept in its record, and one the room has never seen has none yet.
    const { resolved, needsWrite } = seedChannelPlacements(channels, placements, zones);
    if (needsWrite) await onPositionChange(resolved);
    await setOnScreen?.(
      channelId,
      lamps.map((lamp) => ({ name: nameOf(lamp), channelIds: lamp.channelIds })),
    );
  };
  const putBack = (channelIds: readonly number[]) => {
    const { resolved } = seedChannelPlacements(channels, placements, zones);
    void onPositionChange(resolved.map((light) => (light.channelId != null && channelIds.includes(light.channelId) ? { ...light, lookAt: null } : light)));
  };
  const blink = async ({ channelId, lightIds }: HueAreaChannelInfo) => {
    setBlinking(channelId);
    showFailure(null);
    try {
      const { code, details } = await onIdentify(lightIds);
      if (code !== HUE_IDENTIFY_STATUS.OK) {
        console.warn(`[LumaSync] Hue identify: ${code}${details ? ` — ${details}` : ""}`);
        showFailure(code, FAILED_DISMISS_MS);
      }
      // The answer comes as the blink begins, and in a stream that may be a second after the
      // press. The button says it is blinking for as long as the light does.
      if (code === HUE_IDENTIFY_STATUS.OK || code === HUE_IDENTIFY_STATUS.PARTIAL) {
        // It answers again, so the list it did not give can be had.
        if (isAway) onRefresh();
        await new Promise((resolve) => setTimeout(resolve, HUE_IDENTIFY_SIGNAL_MS));
      }
    } finally {
      setBlinking(null);
    }
  };

  const line = lineOf({ channels, isLoading, channelsStatus });
  if (channels.length === 0 && line === null) return null;

  return (
    <section className={styles.lamps} aria-label={t("hue:areaEdit.lights")} data-testid="hue-lamps">
      <Reveal open={line !== null}>{line ? <RowNote tone="status">{t(line)}</RowNote> : null}</Reveal>
      <Reveal open={persistError}>
        <RowNote tone="error">{t("hue:channelMap.saveError")}</RowNote>
      </Reveal>
      <Reveal open={failure !== null}>
        {failure !== null ? (
          <RowNote tone={failure === HUE_IDENTIFY_STATUS.PARTIAL ? "status" : "error"}>
            {t(IDENTIFY_FAILURE[failure] ?? "hue:channelMap.identifyFailed")}
            {failure === HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED ? (
              <>
                {" "}
                <button type="button" className={styles.inlineAction} onClick={onRepair}>
                  {t("hue:runtime.actions.repair")}
                </button>
              </>
            ) : null}
          </RowNote>
        ) : null}
      </Reveal>
      <div className={pageStyles.rows}>
        {lamps.map((lamp) => {
          const { first, channelIds, parts } = lamp;
          const { channelId } = first;
          const name = nameOf(lamp);
          const place = areas && lampPlaceOf(parts, areas.byChannel, syncedPositions);
          const isBlinking = blinking === channelId;
          return (
            <Reveal key={channelId} open>
              <div className={styles.lamp} role="group" aria-label={name} data-testid={`hue-lamp-${channelId}`}>
                <HueLampLook service={first.lightKey?.split(":")[0] ?? null} said={families.get(first.index) ?? "bulb"} areaId={areaId} channelIds={channelIds} name={name} lamps={placements} />
                <div className={styles.said}>
                  <span className={styles.lampName} title={name}>
                    {name}
                  </span>
                  {place === null ? null : (
                    <span className={styles.from}>
                      {place === "byHand" || !onShowInRoom ? (
                        t(PLACE_WORD[place])
                      ) : (
                        <button type="button" className={styles.place} title={t("hue:channelMap.openRoomMap")} onClick={() => onShowInRoom(channelId)}>
                          {t(PLACE_WORD[place])}
                        </button>
                      )}
                      {place === "byHand" ? (
                        <button type="button" className={styles.place} onClick={() => putBack(channelIds)}>
                          {t("hue:look.toPlace")}
                        </button>
                      ) : null}
                    </span>
                  )}
                </div>
                {setOnScreen && areas?.byChannel.has(channelId) ? (
                  <RowButton
                    disabled={!canLight || isAway}
                    title={canLight ? undefined : t("hue:look.turnOnFirst")}
                    aria-label={`${t("hue:look.set")}, ${name}`}
                    onClick={() => void set(channelId)}
                    data-testid={`hue-set-on-screen-${channelId}`}
                  >
                    {t("hue:look.set")}
                  </RowButton>
                ) : null}
                {first.lightIds.length > 0 ? (
                  <RowButton
                    disabled={blinking !== null}
                    aria-busy={isBlinking || undefined}
                    aria-label={`${t("hue:channelMap.identify")}, ${name}`}
                    onClick={() => void blink(first)}
                    data-testid={`hue-chmap-identify-${channelId}`}
                  >
                    <StateSwap
                      fit
                      state={isBlinking ? "busy" : "idle"}
                      faces={{ idle: t("hue:channelMap.identify"), busy: t("hue:channelMap.identifying") }}
                    />
                  </RowButton>
                ) : null}
              </div>
            </Reveal>
          );
        })}
      </div>
    </section>
  );
}
