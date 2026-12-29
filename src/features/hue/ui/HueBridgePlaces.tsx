import { useTranslation } from "react-i18next";

import { HUE_SYNC_STATE, type HueSyncState } from "@/features/hue/model/hueSyncState";
import type { BridgePlaces, BridgePlacesResult } from "@/features/hue/state/useBridgePlaces";
import type { TranslationKey } from "@/features/i18n/catalogue";
import { HUE_RUNTIME_STATUS } from "@/shared/contracts/hue";
import { CHANNEL_WRITEBACK_STATUS } from "@/shared/contracts/roomMap";
import { useHeldFlag } from "@/shared/lib/useHeldFlag";
import { Menu } from "@/shared/ui/Menu/Menu";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowNote, SettingRow } from "@/shared/ui/SettingRow/SettingRow";

import styles from "./HuePage.module.css";

interface HueBridgePlacesProps {
  places: BridgePlaces;
  bridgeIp: string;
  /** Both are off, and the row says why. */
  isStreaming: boolean;
  /** The area is being read, saved or deleted. */
  isBusy: boolean;
  persistError: boolean;
  /** The bridge or the room is another one now, and the open area with it. */
  onChanged: () => void;
  onRepair: () => void;
  onNavigateToRoomMap?: () => void;
}

/** Worth retrying as-is. The rest need a re-pair or a different area layout. */
const RETRYABLE_WRITEBACK_CODES: ReadonlySet<string> = new Set([
  CHANNEL_WRITEBACK_STATUS.NETWORK_ERROR,
  CHANNEL_WRITEBACK_STATUS.SCHEMA_REJECTED,
]);

const SYNC_WORD = {
  [HUE_SYNC_STATE.IN_SYNC]: "hue:channelMap.sync.inSyncShort",
  [HUE_SYNC_STATE.LOCAL_AHEAD]: "hue:channelMap.sync.localAheadShort",
  [HUE_SYNC_STATE.UNKNOWN]: "hue:channelMap.sync.unknownShort",
} as const satisfies Record<HueSyncState, TranslationKey>;

const channelList = (ids: readonly number[]) => ids.map((id) => `#${id}`).join(", ");

/** Whether the bridge has the lamps where the room has them, and the ways to take one for the other. */
export function HueBridgePlaces({ places, bridgeIp, isStreaming, isBusy, persistError, onChanged, onRepair, onNavigateToRoomMap }: HueBridgePlacesProps) {
  const { t } = useTranslation();
  const { syncState, isSaving, isPulling, result } = places;
  const savingShown = useHeldFlag(isSaving);
  const pullingShown = useHeldFlag(isPulling);
  const isAway = isSaving || isPulling;
  const run = (work: () => Promise<boolean>) => void work().then((hasChanged) => hasChanged && onChanged());
  const question = { cancelLabel: t("hue:page.cancel"), testId: "hue-channel-map-confirm", confirmTestId: "hue-channel-map-confirm-yes" };
  // A solid colour holds a channel list with our placements applied as well.
  const isOff = isStreaming || isAway || isBusy || places.isUnread;

  return (
    <SettingRow
      label={t("hue:channelMap.places")}
      testId="hue-bridge-places"
      value={t(savingShown ? "hue:channelMap.saving" : pullingShown ? "hue:channelMap.pulling" : SYNC_WORD[syncState])}
      control={
        <Menu
          label={t("hue:channelMap.more")}
          testId="hue-bridge-places-more"
          // Under the two it holds back, not in a tooltip: a disabled button shows no title.
          note={isStreaming ? t("hue:channelMap.streamingNote") : undefined}
          items={[
            ...(onNavigateToRoomMap ? [{ id: "room", label: t("hue:channelMap.openRoomMap"), onSelect: onNavigateToRoomMap }] : []),
            {
              id: "pull",
              label: t("hue:channelMap.pullFromBridge"),
              disabled: isOff,
              onSelect: () => run(places.pull),
              confirm: {
                ...question,
                title: t("hue:channelMap.pullConfirmTitle"),
                text: t("hue:channelMap.pullConfirm"),
                confirmLabel: t("hue:channelMap.pullFromBridge"),
              },
            },
            {
              id: "save",
              label: t("hue:channelMap.saveToBridgeMenu"),
              disabled: isOff,
              onSelect: () => run(places.save),
              confirm: {
                ...question,
                title: t("hue:channelMap.saveConfirmTitle"),
                text: t("hue:channelMap.saveConfirm", { ip: bridgeIp }),
                confirmLabel: t("hue:channelMap.saveToBridge"),
              },
            },
          ]}
        />
      }
    >
      <Reveal open={syncState === HUE_SYNC_STATE.LOCAL_AHEAD && !isAway}>
        <RowNote tone="status" testId="hue-bridge-places-note">
          {t(places.isHeldByZone ? "hue:channelMap.sync.heldByZone" : "hue:channelMap.sync.localAhead")}
        </RowNote>
      </Reveal>
      <Reveal open={persistError}>
        <RowNote tone="error">{t("hue:channelMap.saveError")}</RowNote>
      </Reveal>
      <Reveal open={result !== null}>{result !== null ? <Result result={result} onRetry={() => run(places.save)} onRepair={onRepair} /> : null}</Reveal>
    </SettingRow>
  );
}

function Result({ result, onRetry, onRepair }: { result: BridgePlacesResult; onRetry: () => void; onRepair: () => void }) {
  const { t } = useTranslation();
  switch (result.kind) {
    case "saved":
      return <RowNote tone="status">{t("hue:channelMap.savedToBridge")}</RowNote>;
    case "savedPartial":
      return (
        <RowNote tone="status">
          {result.skippedIds.length > 0
            ? t("hue:channelMap.savedPartial", { channels: channelList(result.skippedIds) })
            : t("hue:channelMap.savedPartialUnnamed")}
        </RowNote>
      );
    case "pulled":
      return (
        <RowNote tone="status">
          {result.clampedIds.length > 0
            ? t("hue:channelMap.pulledClamped", { channels: channelList(result.clampedIds) })
            : t("hue:channelMap.pulled")}
        </RowNote>
      );
    case "pullFailed":
      return <RowNote tone="error">{t("hue:channelMap.pullFailed")}</RowNote>;
    case "saveFailed": {
      const isRefused = result.code === HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED;
      return (
        <RowNote tone="error">
          {t("hue:channelMap.saveToBridgeError", {
            reason: t(`hue:runtime.writeback.codes.${result.code}`, { defaultValue: result.code }),
          })}
          {isRefused || RETRYABLE_WRITEBACK_CODES.has(result.code) ? (
            <>
              {" "}
              <button type="button" className={styles.inlineAction} onClick={isRefused ? onRepair : onRetry}>
                {t(isRefused ? "hue:runtime.actions.repair" : "hue:channelMap.saveToBridgeErrorRetry")}
              </button>
            </>
          ) : null}
        </RowNote>
      );
    }
  }
}
