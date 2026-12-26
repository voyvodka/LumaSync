import { useTranslation } from "react-i18next";

import { useCapturedDisplays } from "@/features/calibration/state/useCapturedDisplays";
import type { UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";
import { LIGHT_VIEW, lightViewOf, type LightView } from "@/features/lights/model/lightState";
import { lightAdded } from "@/features/lights/state/lightAdded";
import { retryOneLight } from "@/features/lights/state/lightCommands";
import { sameRows, useLightRows } from "@/features/lights/state/lightsStore";
import { FollowedScreen, hasScreenChoice } from "@/features/lights/ui/FollowedScreen";
import { useLightingActions, useRunningLightingMode } from "@/features/mode/state/lightingControl";
import { LaunchAtLoginRow } from "@/features/settings/ui/rows/GeneralRows";
import { HUE_AREA_SPOT, type HueAreaSpot } from "@/shared/contracts/hueAreas";
import { HUE_LIGHT_ID, type LightRow } from "@/shared/contracts/lights";
import { LIGHTING_MODE_KIND } from "@/shared/contracts/mode";
import { ChoiceStrip } from "@/shared/ui/ChoiceStrip/ChoiceStrip";
import { IconCheck } from "@/shared/ui/icons";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";

import type { HueSetup } from "../state/useHueSetup";
import { usePressedLight } from "../state/useLitOnceReady";
import styles from "./AddLight.module.css";
import { AreaMessage } from "./HueRooms";

interface HueLitProps {
  hue: UseHueOnboardingResult;
  setup: HueSetup;
  /** The first light there is: whether LumaSync starts with the computer is asked with it. */
  isFirst: boolean;
  onChange: () => void;
  onDone: () => void;
}

const SIDES = ["front", "left", "right", "behind"] as const;
type Side = (typeof SIDES)[number];

const SIDE_WORD = {
  front: "setup:lit.sides.front",
  left: "setup:lit.sides.left",
  right: "setup:lit.sides.right",
  behind: "setup:lit.sides.behind",
} as const satisfies Record<Side, string>;

const SPOT_OF: Record<Side, HueAreaSpot> = {
  front: HUE_AREA_SPOT.FRONT_MIDDLE,
  left: HUE_AREA_SPOT.MIDDLE_LEFT,
  right: HUE_AREA_SPOT.MIDDLE_RIGHT,
  behind: HUE_AREA_SPOT.BACK_MIDDLE,
};

/** Four answers for the nine places: a lamp behind counts as that, whichever side it is on. */
const SIDE_OF: Record<HueAreaSpot, Side | null> = {
  frontLeft: "left",
  frontMiddle: "front",
  frontRight: "right",
  middleLeft: "left",
  middle: null,
  middleRight: "right",
  backLeft: "behind",
  backMiddle: "behind",
  backRight: "behind",
};

const hueRow = (rows: readonly LightRow[] | null) => rows?.find(({ id }) => id === HUE_LIGHT_ID) ?? null;

/** What Rust has not heard of yet, right after the press. */
const NOT_YET: readonly LightView[] = [LIGHT_VIEW.noLights, LIGHT_VIEW.off, LIGHT_VIEW.ready];

/** Hue is lit: what was guessed on the way, to be put right, and nothing else. */
export function HueLit({ hue, setup, isFirst, onChange, onDone }: HueLitProps) {
  const { t } = useTranslation();
  const { switchLight } = useLightingActions();
  const mode = useRunningLightingMode();
  const row = useLightRows(hueRow, sameRows);
  const isPressed = usePressedLight() === HUE_LIGHT_ID;
  const captured = useCapturedDisplays();
  const { selectedArea } = hue;
  const { message, busy } = setup.editor;

  const view = row === null ? LIGHT_VIEW.off : lightViewOf(row);
  const isLit = view.tone === "lit";
  const isOnItsWay = !isLit && (view.tone === "wait" || (isPressed && NOT_YET.includes(view)));
  const followsScreen = mode?.kind === LIGHTING_MODE_KIND.AMBILIGHT;
  const says = isLit ? t(followsScreen ? "setup:lit.screen" : "setup:lit.on") : isOnItsWay ? t("setup:opening") : t(view.word);
  const again = () => {
    lightAdded.emit({ id: HUE_LIGHT_ID });
    if (row?.on) void retryOneLight(HUE_LIGHT_ID);
    else void switchLight({ id: HUE_LIGHT_ID }, true);
  };

  return (
    <div data-testid="hue-lit">
      <div className={styles.lit} data-lit={isLit || undefined}>
        <p className={styles.litSays} role="status" data-testid="hue-lit-says">
          {isLit ? <IconCheck /> : null}
          {says}
        </p>
        {isLit || isOnItsWay ? null : (
          <RowButton primary onClick={again} data-testid="hue-lit-again">
            {t(view.tone === "fault" ? "device:strip.action.retry" : "setup:light")}
          </RowButton>
        )}
      </div>
      <div className={styles.rows}>
        <div className={styles.row}>
          <span className={styles.text}>
            <span className={styles.name}>{selectedArea?.name}</span>
            <span className={styles.place}>{selectedArea ? t("hue:areas.lights", { count: selectedArea.lightCount }) : null}</span>
          </span>
          <RowButton onClick={() => busy === null && onChange()} aria-disabled={busy !== null || undefined} data-testid="hue-lit-change">
            {t("setup:lit.change")}
          </RowButton>
        </div>
        {followsScreen && hasScreenChoice(captured) ? (
          <div className={styles.row} data-fills="">
            <FollowedScreen captured={captured} />
          </div>
        ) : null}
        {setup.guessed.map((lamp) => {
          const name = lamp.name ?? t("hue:areaEdit.unnamed");
          return (
            <div key={lamp.serviceId} className={styles.row} data-fills="" data-testid="guessed-lamp">
              <span className={styles.name}>{name}</span>
              <ChoiceStrip
                look="stage"
                label={t("hue:areaEdit.where", { name })}
                value={SIDE_OF[setup.spots[lamp.serviceId] ?? lamp.spot]}
                options={SIDES.map((side) => ({ value: side, label: t(SIDE_WORD[side]) }))}
                onChange={(side) => setup.place(lamp, SPOT_OF[side])}
                testIdPrefix="lamp-side-"
              />
            </div>
          );
        })}
      </div>
      {message !== null && !message.isGood ? <AreaMessage message={message} /> : null}
      {isFirst ? <LaunchAtLoginRow /> : null}
      <div className={styles.done}>
        <RowButton primary={isLit} onClick={onDone} data-testid="hue-lit-done">
          {t("setup:lit.done")}
        </RowButton>
      </div>
    </div>
  );
}
