import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { getPreference, previewPreference, setPreference, usePreference } from "@/features/persistence/preferences";
import { ROOM_AMBIENT_DEFAULT } from "@/shared/contracts/shell";
import { Popover } from "@/shared/ui/Popover/Popover";

import { DockSlider } from "./dock/DockSlider";
import styles from "./RoomDaylight.module.css";

const DAYLIGHT_BANDS = {
  night: "roomMap:settings.daylightBand.night",
  dusk: "roomMap:settings.daylightBand.dusk",
  day: "roomMap:settings.daylightBand.day",
} as const;

/** Where the slider reads as night, dusk and day: dusk around the default. */
function daylightBand(percent: number): keyof typeof DAYLIGHT_BANDS {
  if (percent < ROOM_AMBIENT_DEFAULT / 2) return "night";
  return percent < (ROOM_AMBIENT_DEFAULT + 100) / 2 ? "dusk" : "day";
}

/** Where the room is in full daylight and there is none to set: as wide as the button, or the row it stands in moved. */
export function NoDaylight({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <span className={className} aria-hidden="true">
      <IconDaylight />
      <span className={styles.readout}>{t("roomMap:settings.daylightReadout", { percent: 100 })}</span>
    </span>
  );
}

/** How lit the 3D room is with no lamp on, as a value in the corner that opens its slider. */
export function RoomDaylight({ buttonClassName }: { buttonClassName?: string }) {
  const { t } = useTranslation();
  const ambient = usePreference("roomMapAmbient");
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  // The popover renders into the body, so Tab from the button would reach it last.
  useEffect(() => {
    if (open) document.getElementById(id)?.querySelector<HTMLElement>('input[type="range"]')?.focus({ preventScroll: true });
  }, [open, id]);
  const readout = t("roomMap:settings.daylightReadout", { percent: ambient });
  const valueText = t("roomMap:settings.daylightValueText", { percent: ambient, band: t(DAYLIGHT_BANDS[daylightBand(ambient)]) });
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={buttonClassName}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={t("roomMap:view.daylightControl", { value: valueText })}
        title={t("roomMap:settings.daylight")}
        onClick={() => setOpen((was) => !was)}
        data-testid="room-daylight"
      >
        <IconDaylight />
        <span className={styles.readout}>{readout}</span>
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} side="below" width={260} id={id} label={t("roomMap:settings.daylight")} role="dialog">
        <DaylightSlider valueText={valueText} readout={readout} />
      </Popover>
    </>
  );
}

/** Follows the thumb and is saved where it is let go. */
function DaylightSlider({ valueText, readout }: { valueText: string; readout: string }) {
  const { t } = useTranslation();
  const ambient = usePreference("roomMapAmbient");
  // Whether it moved since the last save, not what was saved: another window's write changes the value.
  const moved = useRef(false);
  const commit = useRef((value: number) => {
    if (!moved.current) return;
    moved.current = false;
    void setPreference("roomMapAmbient", value);
  }).current;
  // Closed mid-drag (Esc), the shown value would otherwise never reach the disk.
  useEffect(() => () => commit(getPreference("roomMapAmbient")), [commit]);
  return (
    <div className={styles.row}>
      <span className={styles.label} aria-hidden="true">
        {t("roomMap:settings.daylight")}
      </span>
      <DockSlider
        className={styles.slider}
        label={t("roomMap:settings.daylightRange")}
        ariaValueText={valueText}
        min={0}
        max={100}
        step={1}
        value={ambient}
        onChange={(value) => {
          moved.current = true;
          previewPreference("roomMapAmbient", value);
        }}
        onCommit={commit}
        readout={readout}
        testId="room-ambient"
      />
    </div>
  );
}

/** A sun on the horizon: the whole sun is Solid's, whose tile stands under this button. */
function IconDaylight() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1.5 12h13M4.4 12a3.6 3.6 0 0 1 7.2 0M8 3.9v2M2.8 6.8l1.4 1.4M13.2 6.8l-1.4 1.4" />
    </svg>
  );
}
