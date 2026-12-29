import type { ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";

import { useCapturedDisplays } from "@/features/calibration/state/useCapturedDisplays";
import { usePreference } from "@/features/persistence/preferences";
import { RoomAwareIndicator } from "@/features/room-map/ui/RoomAwareIndicator";
import type { RoomAwareStatus } from "@/features/room-map/model/roomAware";
import { LIGHT_STATE } from "@/shared/contracts/lights";
import { LIGHTING_MODE_KIND, type LightingModeKind } from "@/shared/contracts/mode";
import { lowerFirst } from "@/shared/lib/lowerFirst";
import { useKeptFocus } from "@/shared/lib/useKeptFocus";
import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { IconPlus } from "@/shared/ui/icons";
import { TickWord } from "@/shared/ui/TickWord/TickWord";
import { Toggle } from "@/shared/ui/Toggle/Toggle";
import { useListColours } from "@/features/looks/state/liveColours";

import { leadsOn, needsLeds } from "../model/lightState";
import { canLight, lightName, lightSwitch, type Light } from "../model/lights";
import { FollowedScreen, hasScreenChoice } from "./FollowedScreen";
import { OwnLook } from "./OwnLook";
import { LiveStats } from "./LiveStats";
import styles from "./OutputsRail.module.css";

export interface OutputsRailProps {
  lights: readonly Light[];
  mode: LightingModeKind;
  roomAware: RoomAwareStatus | null;
  isModeTransitioning: boolean;
  onSwitchLight: (light: Light, on: boolean) => void;
  /** Where a light in trouble is put right. */
  onOpenLight?: (light: Light) => void;
  onAddOutput?: () => void;
}

interface OutputRowProps {
  light: Light;
  /** Its switch; `null` where it has none. */
  on: boolean | null;
  busy: boolean;
  onSwitch: (on: boolean) => void;
  onOpen?: () => void;
  children: ReactNode;
}

function OutputRow({ light, on, busy, onSwitch, onOpen, children }: OutputRowProps) {
  const { t } = useTranslation();
  const { tone } = light;
  const leads = leadsOn(light) && onOpen !== undefined;
  const focus = useKeptFocus<HTMLLIElement>(`${leads}:${on !== null}`);
  return (
    <li {...focus} className={styles.row} data-state={light.state} data-tone={tone} data-testid={`output-row-${light.id}`}>
      <OwnLook light={light} />
      {leads ? (
        <button
          type="button"
          className={styles.open}
          title={t(needsLeds(light) ? "shell:notices.actions.ledSetup" : "settings:nav.sections.devices")}
          onClick={onOpen}
          data-testid={`output-open-${light.id}`}
        >
          {children}
          <span className={styles.go} aria-hidden>
            ›
          </span>
        </button>
      ) : (
        children
      )}
      {on === null ? null : (
        <Toggle
          disabled={busy}
          checked={on}
          label={lightName(light, t)}
          onChange={onSwitch}
          data-testid={`output-toggle-${light.id}`}
        />
      )}
    </li>
  );
}

/**
 * The full window's one place that says how the lights are: a row per light the user has, how it is in a
 * word, and its own switch. One in trouble opens its page instead. Lights are added on Devices;
 * the followed screen is at its foot.
 */
export function OutputsRail({
  lights,
  mode,
  roomAware,
  isModeTransitioning,
  onSwitchLight,
  onOpenLight,
  onAddOutput,
}: OutputsRailProps) {
  const { t, i18n } = useTranslation();
  useListColours(true);
  const captured = useCapturedDisplays();
  const showNerdStats = usePreference("showNerdStats");
  const ambilight = mode === LIGHTING_MODE_KIND.AMBILIGHT;
  // Solid and an effect follow no screen; while off, it is the one Ambilight would come back on.
  const screen = lights.length > 0 && (ambilight || mode === LIGHTING_MODE_KIND.OFF) && hasScreenChoice(captured) ? captured : null;
  // Beside the screen the frames come from; with none to name, beside the first light they reach.
  const rated = showNerdStats && !(ambilight && screen) ? lights.find((light) => light.state === LIGHT_STATE.LIT)?.id : undefined;

  const row = (light: Light) => {
    const word = t(light.word);
    const inline = lowerFirst(word, i18n?.language);
    const { device } = light;
    // A cable the OS did not name; with none, there is nothing to say of it.
    const detail = device ?? (light.kind === "usb" && canLight(light) ? t("lights:dock.rows.usbType") : null);
    const what = light.kind === "hue" ? t("hue:page.title") : light.leds === null ? null : t("lights:dock.rows.leds", { count: light.leds });
    return (
      <>
        <span className={styles.text}>
          <span className={styles.name}>
            {lightName(light, t)}
            {/* Device-supplied, so uppercased by English rules ("SERİAL" under lang="tr" otherwise). */}
            {detail === null ? null : <em lang={device === null ? undefined : "en"}> {detail}</em>}
          </span>
          <TickWord id={light.word} className={styles.sub}>
            {canLight(light) && what !== null ? (
              <Trans
                i18nKey="lights:dock.rows.sub"
                values={{ what, word: inline }}
                components={{ b: <b /> }}
              />
            ) : (
              word
            )}
            {light.id === rated ? <LiveStats full /> : null}
          </TickWord>
        </span>
      </>
    );
  };

  return (
    <aside className={styles.rail} aria-label={t("lights:dock.title")} data-testid="outputs">
      <div className={styles.head}>
        <h2 className={styles.title}>
          {t("lights:dock.title")}
          {/* Of one light its switch says it. */}
          {lights.length > 1 ? (
            <span className={styles.count}>
              {" "}
              {t("lights:dock.count", { on: lights.filter((light) => light.on).length, total: lights.length })}
            </span>
          ) : null}
        </h2>
        {/* The list of what can be added, on Devices. */}
        <IconButton
          label={t("lights:stage.addLight")}
          icon={<IconPlus />}
          onClick={onAddOutput}
          data-testid="lights-add-output"
        />
      </div>
      <ul className={styles.list}>
        {lights.map((light) => (
          <OutputRow
            key={light.id}
            light={light}
            on={lightSwitch(light)}
            busy={isModeTransitioning}
            onSwitch={(on) => onSwitchLight(light, on)}
            onOpen={onOpenLight && (() => onOpenLight(light))}
          >
            {row(light)}
          </OutputRow>
        ))}
      </ul>
      {roomAware && <RoomAwareIndicator variant="inline" status={roomAware} />}
      {screen && (
        <div className={styles.foot}>
          <FollowedScreen captured={screen} stats={ambilight && showNerdStats ? <LiveStats full /> : undefined} />
        </div>
      )}
    </aside>
  );
}
