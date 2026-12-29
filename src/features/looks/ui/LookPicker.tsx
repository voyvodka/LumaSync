import { lazy, type RefObject, Suspense, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { FAMILY_KEY } from "@/features/room-map/ui/view/viewLightLabel";
import type { LightRow } from "@/shared/contracts/lights";
import type { HueFixture } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";
import { Popover } from "@/shared/ui/Popover/Popover";
import { RowNote } from "@/shared/ui/SettingRow/SettingRow";

import { factsOf, lookOf, type Resolved } from "../model/lookFacts";
import { useKnownLooks } from "../state/knownLooks";
import { setLook } from "../state/setLook";
import { useRowLook } from "../state/useLooks";
import styles from "./LookMark.module.css";
import { LookMark, type LookMarkProps } from "./LookMark";

const LampGrid = lazy(() => import("@/features/room-map/ui/objects/LampGrid").then((module) => ({ default: module.LampGrid })));
/** As wide as the room's card has the same pictures. */
const GRID_PX = 372;

interface LookPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  label: string;
  picked: HueFixture | null;
  /** What it is while the user picks none; `null` where nobody says. */
  said: HueFixture | null;
  /** What stands on a desk comes first. */
  isDevice?: boolean;
  /** Whether it was kept. The pictures stay up until it is, and say so when it is not. */
  onPick: (look: HueFixture | null) => Promise<boolean>;
}

/** The pictures the room has for its lamps. */
function LookPopover({ open, onClose, anchorRef, label, picked, said, isDevice, onPick }: LookPopoverProps) {
  const { t } = useTranslation();
  const [isFailed, setIsFailed] = useState(false);
  const close = () => {
    setIsFailed(false);
    onClose();
  };
  return (
    <Popover open={open} onClose={close} anchorRef={anchorRef} side="below" width={GRID_PX} label={label} role="dialog">
      {isFailed ? <RowNote tone="error">{t("device:light.notSaved")}</RowNote> : null}
      <Suspense fallback={<div style={{ height: "min(420px, 50vh)" }} />}>
        <LampGrid
          picked={picked}
          said={said}
          isSaid={said !== null}
          isDevice={isDevice}
          onPick={(look) => {
            setIsFailed(false);
            void onPick(look).then((isKept) => (isKept ? close() : setIsFailed(true)));
          }}
        />
      </Suspense>
    </Popover>
  );
}

/** The picture as the button that changes it. */
export function LookPicker({ name, picked, said, isDevice, onPick, ...mark }: LookMarkProps & Pick<LookPopoverProps, "picked" | "said" | "isDevice" | "onPick"> & { name: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement | null>(null);
  const label = t("lights:look.change", { name });
  return (
    <>
      <button ref={ref} type="button" className={styles.button} title={t("lights:look.title")} aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((was) => !was)} data-testid="look-pick">
        <LookMark {...mark} />
      </button>
      <LookPopover open={open} onClose={() => setOpen(false)} anchorRef={ref} label={label} picked={picked} said={said} isDevice={isDevice} onPick={onPick} />
    </>
  );
}

const ofDesk = ({ brand }: LightRow) => brand !== null && ["lamp_array", "openrgb", "asus", "gigabyte", "msi"].includes(brand);
const saidOf = ({ look, isGuess }: Resolved) => (isGuess ? null : look);

/** The picture of a light: a button where the user can say what it is, which is every light but a strip and the Hue area. */
export function LightLook({ light, name, tone }: { light: LightRow; name: string; tone?: LookMarkProps["tone"] }) {
  const { look, isGuess } = useRowLook(light);
  const known = useKnownLooks(light.device !== null);
  if (light.device === null) return <LookMark look={look} colour={light.id} tone={tone} />;
  return (
    <LookPicker
      name={name}
      look={look}
      colour={light.id}
      tone={tone}
      picked={light.device.look ?? (isGuess ? look : null)}
      said={saidOf(lookOf({ ...factsOf(light), look: null }, known))}
      isDevice={ofDesk(light)}
      onPick={(next) => setLook(light.id, next)}
    />
  );
}

const LIKELY: readonly HueFixture[] = ["keyboard", "mouse", "headset", "mousePad", "speakers", "pcTower"];
const LIKELY_LAMP: readonly HueFixture[] = ["lightstrip", "playBar", "signe", "tableLamp", "ceiling", "bulb"];

/** Asked of a light that nothing says it of, as it was added. Passed over, it stays a small device. */
export function LookQuestion({ light, name }: { light: LightRow; name: string }) {
  const { t } = useTranslation();
  const { look, isGuess } = useRowLook(light);
  const [open, setOpen] = useState(false);
  const [isFailed, setIsFailed] = useState(false);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  if (!isGuess) return null;
  const pick = (next: HueFixture | null) => setLook(light.id, next);
  const label = t("lights:look.change", { name });
  return (
    <span className={styles.ask} role="group" aria-label={`${t("lights:look.ask")} ${name}`} data-testid="look-ask">
      <span className={styles.question} role={isFailed ? "alert" : undefined}>{t(isFailed ? "device:light.notSaved" : "lights:look.ask")}</span>
      {(ofDesk(light) ? LIKELY : LIKELY_LAMP).map((one) => (
        <button key={one} type="button" className={styles.choice} title={t(FAMILY_KEY[one])} aria-label={t(FAMILY_KEY[one])} onClick={() => void pick(one).then((isKept) => setIsFailed(!isKept))}>
          <LookMark look={one} />
        </button>
      ))}
      <button ref={moreRef} type="button" className={cx(styles.choice, styles.more)} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
        {t("lights:look.more")}
      </button>
      <LookPopover open={open} onClose={() => setOpen(false)} anchorRef={moreRef} label={label} picked={look} said={null} isDevice={ofDesk(light)} onPick={pick} />
    </span>
  );
}
