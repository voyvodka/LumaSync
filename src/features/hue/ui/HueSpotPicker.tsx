import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";

import { HUE_IDENTIFY_SIGNAL_MS, HUE_IDENTIFY_STATUS, type HueIdentifyStatus } from "@/shared/contracts/hue";
import { HUE_AREA_SPOT, type HueAreaLight, type HueAreaSpot } from "@/shared/contracts/hueAreas";
import { cx } from "@/shared/lib/cx";
import { prefersReducedMotion } from "@/shared/lib/motion";
import { Popover } from "@/shared/ui/Popover/Popover";

import styles from "./HueArea.module.css";

const SPOTS = Object.values(HUE_AREA_SPOT);
const ACROSS = 3;
/** Long enough to see the mark land before the picker goes, as a pick from a list does. */
const LANDING_MS = 160;

type Blink = "asked" | "blinks" | "over" | "blocked" | "failed";

interface HueSpotPickerProps {
  /** The light it is about; the last one while it closes. */
  light: HueAreaLight | null;
  name: string;
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  spot: HueAreaSpot;
  /** It stands at `spot`; else that is only where the arrows start. */
  isThere: boolean;
  /** Where the area's other lights stand. */
  taken: ReadonlySet<HueAreaSpot>;
  onPick: (spot: HueAreaSpot) => void;
  onIdentify: (lightIds: string[]) => Promise<HueIdentifyStatus>;
}

/** Where a light stands, for someone who never opens the room: the light blinks, and the user presses where. */
export function HueSpotPicker({ light, name, open, onClose, anchorRef, spot, isThere, taken, onPick, onIdentify }: HueSpotPickerProps) {
  const { t } = useTranslation();
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [blink, setBlink] = useState<Blink>("asked");
  const [landing, setLanding] = useState<HueAreaSpot | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const from = landing ?? spot;
  const shown = isThere ? from : landing;

  // The answer of a light the picker has moved on from says nothing of this one.
  const turn = useRef(0);
  const askToBlink = () => {
    const mine = ++turn.current;
    const settle = (next: Blink) => mine === turn.current && setBlink(next);
    if (!light?.lightId) return setBlink("failed");
    setBlink("asked");
    void onIdentify([light.lightId]).then(({ code, details }) => {
      if (code !== HUE_IDENTIFY_STATUS.OK) {
        console.warn(`[LumaSync] Hue identify: ${code}${details ? ` — ${details}` : ""}`);
        return settle(code === HUE_IDENTIFY_STATUS.BLOCKED_STREAMING ? "blocked" : "failed");
      }
      settle("blinks");
      setTimeout(() => settle("over"), HUE_IDENTIFY_SIGNAL_MS);
    });
  };

  const serviceId = light?.serviceId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per opening, for the light it opens on
  useEffect(() => {
    if (!open) return;
    askToBlink();
    gridRef.current?.querySelector<HTMLElement>(`[data-spot="${spot}"]`)?.focus();
    return () => {
      turn.current += 1;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      setLanding(null);
    };
  }, [open, serviceId]);

  const pick = (next: HueAreaSpot) => {
    if (timer.current) return;
    setLanding(next);
    timer.current = setTimeout(() => {
      timer.current = null;
      onPick(next);
    }, prefersReducedMotion() ? 0 : LANDING_MS);
  };

  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -ACROSS, ArrowDown: ACROSS }[event.key];
    const from = SPOTS.findIndex((one) => one === (event.target as HTMLElement).dataset.spot);
    if (by === undefined || from < 0) return;
    event.preventDefault();
    const to = from + by;
    const staysInRow = Math.abs(by) !== 1 || Math.floor(to / ACROSS) === Math.floor(from / ACROSS);
    if (to >= 0 && to < SPOTS.length && staysInRow) gridRef.current?.querySelector<HTMLElement>(`[data-spot="${SPOTS[to]}"]`)?.focus();
  };

  const question = t("hue:areaEdit.where", { name });
  return (
    <Popover open={open} onClose={onClose} anchorRef={anchorRef} side="below" width={208} role="dialog" label={question}>
      <div className={styles.where} data-testid="hue-spot-picker">
        <p className={styles.question}>{question}</p>
        <div className={styles.blink} role="status">
          {blink === "blinks" ? (
            t("hue:channelMap.identifying")
          ) : blink === "blocked" ? (
            t("hue:areaEdit.blinkBlocked")
          ) : blink === "failed" ? (
            t("hue:areaEdit.blinkFailed")
          ) : blink === "over" ? (
            <button type="button" className={styles.wayOut} onClick={askToBlink}>
              {t("hue:channelMap.identify")}
            </button>
          ) : null}
        </div>
        <div className={styles.room}>
          <span className={styles.screen}>{t("hue:areaEdit.screen")}</span>
          {/* One stop for Tab, the arrows inside, as in a grid of choices. */}
          <div ref={gridRef} className={styles.spots} role="group" aria-label={question} onKeyDown={step}>
            {SPOTS.map((one) => (
              <button
                key={one}
                type="button"
                className={cx(styles.spot)}
                aria-label={t(`hue:areaEdit.spots.${one}`)}
                aria-pressed={one === shown}
                tabIndex={one === from ? 0 : -1}
                data-spot={one}
                data-taken={taken.has(one) || undefined}
                onClick={() => pick(one)}
              />
            ))}
          </div>
        </div>
      </div>
    </Popover>
  );
}
