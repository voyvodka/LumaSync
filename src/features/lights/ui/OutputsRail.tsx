import { useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";

import type { LocalSink } from "@/features/device/localSink";
import { openLedPreview } from "@/features/preview/openLedPreview";
import { PREVIEW_OPEN_FAILURE_COPY, type PreviewOpenFailure } from "@/features/preview/previewOpenFailure";
import { RoomAwareIndicator } from "@/features/room-map/ui/RoomAwareIndicator";
import type { RoomAwareStatus } from "@/features/room-map/model/roomAware";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";
import { lowerFirst } from "@/shared/lib/lowerFirst";
import { Callout } from "@/shared/ui/Callout/Callout";
import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { IconPlus } from "@/shared/ui/icons";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { TickWord } from "@/shared/ui/TickWord/TickWord";
import { Toggle } from "@/shared/ui/Toggle/Toggle";
import { LIGHT_STATE } from "../model/lightState";
import { canLight, lightName, lightStateView, lightSwitch, targetsAfterToggle, type Light, type LightSwitch } from "../model/lights";
import styles from "./OutputsRail.module.css";
import { useKeptFocus } from "./useKeptFocus";

export interface OutputsRailProps {
  lights: readonly Light[];
  outputTargets: HueRuntimeTarget[];
  /** What the strip is bound to, named beside it. */
  localSink: LocalSink | null;
  totalLeds?: number;
  roomAware: RoomAwareStatus | null;
  isModeTransitioning: boolean;
  onOutputTargetsChange: (targets: HueRuntimeTarget[]) => void;
  /** Where a light in trouble is put right. */
  onOpenLight?: (light: Light) => void;
  onAddOutput?: () => void;
}

interface OutputRowProps {
  light: Light;
  control: LightSwitch | null;
  busy: boolean;
  onToggle: () => void;
  onOpen?: () => void;
  children: ReactNode;
}

function OutputRow({ light, control, busy, onToggle, onOpen, children }: OutputRowProps) {
  const { t } = useTranslation();
  const { tone } = lightStateView(light);
  const leadsOn = tone === "fault" && onOpen !== undefined;
  const focus = useKeptFocus<HTMLLIElement>(`${leadsOn}:${control !== null}`);
  return (
    <li {...focus} className={styles.row} data-state={light.state} data-tone={tone} data-testid={`output-row-${light.target}`}>
      {leadsOn ? (
        <button
          type="button"
          className={styles.open}
          title={t(light.state === LIGHT_STATE.NO_LEDS ? "shell:notices.actions.ledSetup" : "settings:nav.sections.devices")}
          onClick={onOpen}
          data-testid={`output-open-${light.target}`}
        >
          {children}
          <span className={styles.go} aria-hidden>
            ›
          </span>
        </button>
      ) : (
        children
      )}
      {control ? (
        <Toggle
          disabled={busy || control.disabled}
          checked={control.checked}
          label={lightName(light, t)}
          onChange={onToggle}
          data-testid={`output-toggle-${light.target}`}
        />
      ) : null}
    </li>
  );
}

/**
 * Where the light goes: one row per light, how it is in a word, a switch to leave it out. One in
 * trouble opens its page instead. Lights are added on Devices; the preview opens from here.
 */
export function OutputsRail({
  lights,
  outputTargets,
  localSink,
  totalLeds = 0,
  roomAware,
  isModeTransitioning,
  onOutputTargetsChange,
  onOpenLight,
  onAddOutput,
}: OutputsRailProps) {
  const { t, i18n } = useTranslation();
  const [previewFailure, setPreviewFailure] = useState<PreviewOpenFailure | null>(null);

  const row = (light: Light) => {
    const view = lightStateView(light);
    const word = t(view.word);
    const inline = lowerFirst(word, i18n?.language);
    // What is actually bound: WLED's LAN address, or the USB product string the OS reported.
    const bound = light.target === "usb" ? localSink : null;
    const detail =
      light.kind === "hue"
        ? t("lights:dock.rows.hueType")
        : bound === null
          ? null
          : bound.transport === "wled"
            ? bound.id
            : (bound.product ?? t("lights:dock.rows.usbType"));
    const what = light.kind === "hue" ? t("hue:page.title") : t("lights:dock.rows.leds", { count: totalLeds });
    return (
      <>
        <span className={styles.dot} aria-hidden />
        <span className={styles.text}>
          <span className={styles.name}>
            {lightName(light, t)}
            {/* Device-supplied, so uppercased by English rules ("SERİAL" under lang="tr" otherwise). */}
            {detail === null ? null : <em lang={bound?.transport === "wled" || bound?.product ? "en" : undefined}> {detail}</em>}
          </span>
          <TickWord id={light.state} className={styles.sub}>
            {canLight(light) ? (
              <Trans
                i18nKey="lights:dock.rows.sub"
                values={{ what, word: inline }}
                components={{ b: <b /> }}
              />
            ) : (
              word
            )}
          </TickWord>
        </span>
      </>
    );
  };

  return (
    <aside className={styles.rail} aria-label={t("lights:dock.outputs")}>
      <div className={styles.head}>
        <h2 className={styles.title}>{t("lights:dock.outputs")}</h2>
        {/* Only opens Devices: it used to write an empty Hue zone at the room's origin. */}
        <IconButton
          label={t("lights:dock.addAria")}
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
            control={lightSwitch(light, lights)}
            busy={isModeTransitioning}
            onToggle={() => onOutputTargetsChange(targetsAfterToggle(light, lights, outputTargets))}
            onOpen={onOpenLight && (() => onOpenLight(light))}
          >
            {row(light)}
          </OutputRow>
        ))}
      </ul>
      {roomAware && <RoomAwareIndicator variant="inline" status={roomAware} />}
      <div className={styles.foot}>
        <button
          type="button"
          className={styles.preview}
          onClick={() => {
            setPreviewFailure(null);
            void openLedPreview().then(setPreviewFailure, (error: unknown) => {
              console.error("[LumaSync] opening the LED preview from Lights failed:", error);
            });
          }}
          data-testid="lights-open-preview"
        >
          {t("lights:dock.preview")}
        </button>
        <Reveal open={previewFailure !== null}>
          {previewFailure ? (
            <Callout tone="error" className={styles.failure}>
              {t(PREVIEW_OPEN_FAILURE_COPY[previewFailure])}
            </Callout>
          ) : null}
        </Reveal>
      </div>
    </aside>
  );
}
