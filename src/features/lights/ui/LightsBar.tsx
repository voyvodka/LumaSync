import type { TFunction } from "i18next";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useLightingActions, useLightingControlState, type LightingControlState } from "@/features/mode/state/lightingControl";
import { usePreference } from "@/features/persistence/preferences";
import { LIGHT_STATE } from "@/shared/contracts/lights";
import { cx } from "@/shared/lib/cx";
import { useKeptFocus } from "@/shared/lib/useKeptFocus";
import { IconChevronDown } from "@/shared/ui/icons";
import { Popover } from "@/shared/ui/Popover/Popover";
import { TickWord } from "@/shared/ui/TickWord/TickWord";
import { Toggle } from "@/shared/ui/Toggle/Toggle";

import { useListColours } from "@/features/looks/state/liveColours";

import { isNotDriven, leadsOn, needsLeds, type LightTone } from "../model/lightState";
import { hasOwnLight, isInTrouble, lightName, lightSwitch, type Light } from "../model/lights";
import { useLights, useOpenLight } from "../state/lights";
import styles from "./LightsBar.module.css";
import { OwnLook } from "./OwnLook";
import { LiveStats } from "./LiveStats";

/** One more and their names no longer fit beside each other at the compact window's width. */
const MAX_SIDE_BY_SIDE = 2;

const LIGHTS_BAR_HEIGHT_PX = 48;

/** None without a light: the stage above then has the one step there is. */
export function lightsBarHeightPx(lights: readonly Light[]): number {
  return lights.length > 0 ? LIGHTS_BAR_HEIGHT_PX : 0;
}

const selectBusy = (state: LightingControlState) => state.isModeTransitioning;

/**
 * The compact window's foot: each light the user has, how it is in a word, and its switch. One in
 * trouble is a button to where it is put right, and keeps its switch where that is a way on too. More
 * than two are one line that names the trouble and opens the list.
 */
export function LightsBar() {
  const { t } = useTranslation();
  const lights = useLights();
  useListColours(lights.length > 0);
  const [open, setOpen] = useState(false);
  const barRef = useRef<HTMLButtonElement | null>(null);
  const listId = useId();
  if (lights.length === 0) return null;

  // Stats for nerds: the rate stands beside the first light that gets it.
  const rated = lights.find((light) => light.state === LIGHT_STATE.LIT)?.id;
  const cells = lights.map((light) => (
    <LightCell key={light.id} light={light} lights={lights} rated={light.id === rated} onLeave={() => setOpen(false)} />
  ));
  if (lights.length <= MAX_SIDE_BY_SIDE) {
    return (
      <div className={styles.bar} role="group" aria-label={t("lights:bar.title")} style={{ height: LIGHTS_BAR_HEIGHT_PX }} data-popover-floor="" data-testid="lights-bar">
        {cells}
      </div>
    );
  }
  const summary = summaryOf(lights);
  return (
    <div className={styles.bar} style={{ height: LIGHTS_BAR_HEIGHT_PX }} data-popover-floor="" data-testid="lights-bar">
      <button
        ref={barRef}
        type="button"
        className={cx(styles.cell, styles.press)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((was) => !was)}
        data-testid="lights-bar-all"
      >
        <span className={styles.text}>
          <span className={styles.name}>{t("lights:bar.count", { count: lights.length })}</span>
          {/* A long name gives way; the word and how many more there are stay whole. */}
          <span className={cx(styles.word, styles.summary)} data-tone={summary.tone}>
            {summary.light ? <span className={styles.who}>{lightName(summary.light, t)}</span> : null}
            <span className={styles.says}>{summary.says(t)}</span>
          </span>
        </span>
        <span className={styles.chevron} aria-hidden>
          <IconChevronDown />
        </span>
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={barRef}
        side="above"
        width={296}
        id={listId}
        label={t("lights:bar.title")}
        role="dialog"
      >
        <div className={styles.list}>{cells}</div>
      </Popover>
    </div>
  );
}

interface Summary {
  /** The light it names, where it is about one. */
  light: Light | null;
  tone: LightTone;
  says: (t: TFunction) => string;
}

/**
 * What one line says of many: the first in trouble, else the first chosen one still on its way, else
 * how many are lit, else how they stand. One this build does not drive says so in its own row: it would hold
 * the line for good. Only where there is no other does the line say it.
 */
function summaryOf(all: readonly Light[]): Summary {
  const lights = hasOwnLight(all) ? all.filter((light) => !isNotDriven(light)) : all;
  const about = (some: readonly Light[]): Summary => ({
    light: some[0]!,
    tone: some[0]!.tone,
    says: (t) =>
      some.length > 1
        ? t("lights:bar.saysMore", { word: t(some[0]!.word), more: some.length - 1 })
        : t("lights:bar.says", { word: t(some[0]!.word) }),
  });
  const faults = lights.filter(isInTrouble);
  if (faults.length > 0) return about(faults);
  const waits = lights.filter((light) => light.tone === "wait");
  const awaited = waits.filter((light) => light.on);
  if (awaited.length > 0 && waits.length < lights.length) return about(awaited);
  const lit = lights.filter((light) => light.state === LIGHT_STATE.LIT);
  if (lit.length > 0) return { light: null, tone: "lit", says: (t) => t("lights:bar.lit", { count: lit.length }) };
  const first = lights.find((light) => light.on) ?? lights[0]!;
  return { light: null, tone: first.tone, says: (t) => t(first.word) };
}

interface LightCellProps {
  light: Light;
  lights: readonly Light[];
  rated: boolean;
  onLeave: () => void;
}

function LightCell({ light, lights, rated, onLeave }: LightCellProps) {
  const { t } = useTranslation();
  const isModeTransitioning = useLightingControlState(selectBusy);
  const { switchLight } = useLightingActions();
  const openLight = useOpenLight();
  const showNerdStats = usePreference("showNerdStats");
  const on = lightSwitch(light);
  // The only light there is: turning it off is what the power button does. One found off has its switch,
  // which stays while the bar does: gone under the press that used it, it read as a stall.
  const isOff = !light.on;
  const [wasOff, setWasOff] = useState(isOff);
  if (isOff && !wasOff) setWasOff(true);
  const toggle = on !== null && (lights.length > 1 || wasOff);
  const leads = leadsOn(light);
  const focus = useKeptFocus<HTMLDivElement>(`${leads}:${toggle}`);
  const text = (
    <span className={styles.text}>
      <span className={styles.name}>{lightName(light, t)}</span>
      <span className={styles.word} data-tone={light.tone}>
        <TickWord id={light.word}>{t(light.word)}</TickWord>
        {rated && showNerdStats ? <LiveStats /> : null}
      </span>
    </span>
  );
  return (
    <div {...focus} className={cx(styles.cell, leads && styles.leads)} data-state={light.state} data-tone={light.tone} data-testid={`light-${light.id}`}>
      <OwnLook light={light} />
      {leads ? (
        <button
          type="button"
          className={cx(styles.cell, styles.press)}
          title={t(needsLeds(light) ? "shell:notices.actions.ledSetup" : "settings:nav.sections.devices")}
          onClick={() => {
            onLeave();
            openLight(light);
          }}
          data-testid={`light-open-${light.id}`}
        >
          {text}
          <span className={styles.go} aria-hidden>
            ›
          </span>
        </button>
      ) : (
        text
      )}
      {toggle ? (
        <Toggle
          checked={on}
          disabled={isModeTransitioning}
          label={lightName(light, t)}
          onChange={(next) => switchLight(light, next)}
          data-testid={`light-switch-${light.id}`}
        />
      ) : null}
    </div>
  );
}
