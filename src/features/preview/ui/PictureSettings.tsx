import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { LatencyResult, PreviewSession } from "@/shared/contracts/preview";
import { IconInfoAlt } from "@/shared/ui/icons";
import { RangeRow } from "@/shared/ui/RangeRow/RangeRow";
import { TickWord } from "@/shared/ui/TickWord/TickWord";
import { Toggle } from "@/shared/ui/Toggle/Toggle";

import { useLatencyResult } from "../state/useLatencyResult";
import styles from "./PictureSettings.module.css";

export type PlayingSession = Extract<PreviewSession, { state: "scene" }>;

interface PictureSettingsProps {
  session: PlayingSession;
  onBrightness: (brightness: number) => void;
  onBlackBars: (enabled: boolean) => void;
  /** The explanation on show in the bar's line, or `null`. */
  explained: string | null;
  onExplain: (text: string | null) => void;
}

/** What only the playing picture has: its own brightness, and the one thing it is for. Never saved. */
export function PictureSettings({ session, onBrightness, onBlackBars, explained, onExplain }: PictureSettingsProps) {
  const { t } = useTranslation();
  return (
    <div className={styles.box}>
      <div className={styles.row} data-testid="bar-settings">
        <Brightness brightness={session.sceneBrightness} onChange={onBrightness} />
        {session.scene === "letterbox" ? (
          <Setting
            label={t("lights:signal.profile.blackBorder")}
            about={t("lights:signal.profile.blackBorderTipLabel")}
            info={t("lights:signal.profile.blackBorderTip")}
            explained={explained}
            onExplain={onExplain}
          >
            <Toggle
              checked={session.sceneBlackBorders}
              label={t("lights:signal.profile.blackBorder")}
              onChange={onBlackBars}
              data-testid="bar-black-bars"
            />
          </Setting>
        ) : null}
        {session.scene === "latency" ? <Latency explained={explained} onExplain={onExplain} /> : null}
      </div>
    </div>
  );
}

/** A drag keeps its own value until it ends, so a slower answer does not pull the thumb back. */
function Brightness({ brightness, onChange }: { brightness: number; onChange: (brightness: number) => void }) {
  const { t } = useTranslation();
  const [percent, setPercent] = useState(() => Math.round(brightness * 100));
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!dragging) setPercent(Math.round(brightness * 100));
  }, [dragging, brightness]);

  return (
    <RangeRow
      label={t("common:mode.brightness")}
      valueLabel={t("common:percent", { value: percent })}
      min={0}
      max={100}
      step={1}
      value={percent}
      onDragStart={() => setDragging(true)}
      onDragEnd={() => setDragging(false)}
      onChange={(next) => {
        setPercent(next);
        onChange(next / 100);
      }}
      testId="bar-brightness"
    />
  );
}

function Latency(props: Pick<PictureSettingsProps, "explained" | "onExplain">) {
  const { t } = useTranslation();
  const result: LatencyResult | null = useLatencyResult(true);
  const measured = result !== null && result.samplesMs.length > 0;
  const unseen = result !== null && !measured && result.dropped > 0;
  // The first answer comes in where "Measuring…" stood; a median moving after that just updates.
  const form = measured ? "measured" : unseen ? "unseen" : "measuring";
  return (
    <Setting label={t("preview:latency.label")} about={t("preview:latency.about")} info={t("preview:latency.info")} {...props}>
      <span className={styles.value} role="status" data-testid="bar-delay">
        <TickWord id={form}>
          {measured
            ? t("preview:latency.value", { ms: Math.round(result.medianMs) })
            : unseen
              ? t("preview:latency.unseen")
              : t("preview:latency.measuring")}
        </TickWord>
      </span>
    </Setting>
  );
}

interface SettingProps extends Pick<PictureSettingsProps, "explained" | "onExplain"> {
  label: string;
  about: string;
  info: string;
  children: ReactNode;
}

/** The explanation goes to the bar's line: a card beside it would be cut off by the window. */
function Setting({ label, about, info, explained, onExplain, children }: SettingProps) {
  const open = explained === info;
  return (
    <div className={styles.setting}>
      <span className={styles.label}>{label}</span>
      <button
        type="button"
        className={styles.info}
        aria-label={about}
        aria-expanded={open}
        onClick={() => onExplain(open ? null : info)}
        data-testid="bar-info"
      >
        <IconInfoAlt />
      </button>
      <span className={styles.control}>{children}</span>
    </div>
  );
}
