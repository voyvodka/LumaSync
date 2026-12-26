import { type CSSProperties, type KeyboardEvent, type ReactNode, type Ref, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { HueChannelPlacement } from "@/shared/contracts/roomMap";
import { IconButton } from "@/shared/ui/IconButton/IconButton";

import type { LightNames } from "../../model/lightNames";
import type { ViewLight } from "../../model/viewLights";
import type { LightNow } from "../../state/useUsbStripStatus";
import { Identity } from "../dock/CardParts";
import parts from "../dock/CardParts.module.css";
import { DockFrame } from "../dock/DockFrame";
import { IconBack, IconLights } from "../dock/dockIcons";
import { HueAreaNote, type PaletteHueArea } from "../dock/HueAreaNote";
import { RailButton } from "../dock/RailButton";
import { AllLightsGlyph } from "./AllLightsGlyph";
import styles from "./RoomViewDock.module.css";
import type { LightControls } from "./useLightControls";
import { ViewLightCard } from "./ViewLightCard";

export interface RoomViewDockProps {
  hue: PaletteHueArea | null;
  /** The light its card is of, or null for all of them. */
  selected: { light: ViewLight; now?: LightNow; controls: LightControls | null } | null;
  /** How many are picked together; their card says no more. */
  several: number;
  /** The lights of the list, how many of them can be lit, and how many have a colour of their own now. */
  count: { all: number; on: number; hue: number; painted: number };
  /** How bright the room's lights are, 0–1; null while they are off. */
  level: number | null;
  /** What they glow in now, for the drawing of them all. */
  colour: string | null;
  list: { open: boolean; id: string; buttonRef: Ref<HTMLButtonElement>; onReach: () => void; onToggle: (byKeys: boolean) => void };
  channels?: readonly HueChannelPlacement[];
  names: LightNames;
  /** The light that is picked, laid out straight to be coloured in stretches. */
  bar?: ReactNode;
  onBack: () => void;
  /** Opens Edit on it; absent for one with no place in the room. */
  onEdit?: () => void;
  /** Gives it a place in the room, in Edit. */
  onPlace?: () => void;
  onDrive?: (channelIndex: number) => void;
  /** Hands the keys back to the room. */
  onFocusStage: () => void;
}

/**
 * The View face's dock, the same box as the editor's: the button of the list, and beside it all the lights in a line, or
 * the card of what is picked. Back from the keyboard lands on the button, from the pointer it hands the keys to the
 * room; a light picked elsewhere leaves focus where it was and is announced instead.
 */
export function RoomViewDock({ hue, selected, several, count, level, colour, list, channels = [], names, bar, onBack, onEdit, onPlace, onDrive, onFocusStage }: RoomViewDockProps) {
  const { t } = useTranslation();
  const contentRef = useRef<HTMLDivElement | null>(null);
  const noteRef = useRef<HTMLSpanElement | null>(null);
  const driven = useRef(false);
  const [announcement, setAnnouncement] = useState("");
  const target = selected?.light.id ?? (several > 0 ? `${several}` : null);
  const name = selected?.light.name ?? (several > 0 ? t("roomMap:view.lightCount", { count: several }) : null);

  const firstRender = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `target` is the trigger — only a new pick moves focus or speaks
  useLayoutEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    // The light that took a house light's place has a card of its own, and the press was in the one before.
    if (driven.current) Array.from(contentRef.current?.querySelectorAll<HTMLElement>("[data-dock-first]") ?? []).find((element) => !element.closest("[inert]"))?.focus();
    setAnnouncement(!driven.current && name !== null ? t("roomMap:view.selected", { name }) : "");
    driven.current = false;
  }, [target]);

  // A press the selection never answered must not move focus when the next one comes from the room.
  useEffect(() => {
    const forget = (event: Event) => {
      if (!contentRef.current?.contains(event.target as Node)) driven.current = false;
    };
    document.addEventListener("pointerdown", forget, true);
    return () => document.removeEventListener("pointerdown", forget, true);
  }, []);

  const railRef = useRef<HTMLDivElement | null>(null);
  const back = (keyboard: boolean) => {
    onBack();
    if (keyboard) railRef.current?.querySelector("button")?.focus();
    else onFocusStage();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || !event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    if (target !== null) back(true);
    else onFocusStage();
  };

  const percent = Math.round((level ?? 0) * 100);
  const backButton = (
    <div className={styles.back}>
      <IconButton className={parts.icon} label={t("roomMap:view.back")} icon={<IconBack />} data-dock-first="" data-testid="view-card-back" onClick={(event) => back(event.detail === 0)} />
    </div>
  );
  const everyone = (
    <span style={{ "--lm-amber": colour ?? "var(--lm-ink-faint)" } as CSSProperties}>
      <AllLightsGlyph />
    </span>
  );

  return (
    <DockFrame
      contentRef={contentRef}
      label={t("roomMap:view.dock")}
      // One page for every card: a pick of another lamp shows its card in place, without a fade.
      page={selected ? "card" : several > 0 ? "several" : "all"}
      onKeyDown={onKeyDown}
      testId="room-view-dock"
      glass
      rail={
        <div ref={railRef}>
          <RailButton
            ref={list.buttonRef}
            label={t("roomMap:view.lights.label")}
            icon={<IconLights />}
            open={list.open}
            controls={list.open ? list.id : undefined}
            testId="view-lights-button"
            onReach={list.onReach}
            onClick={(event) => list.onToggle(event.detail === 0)}
          />
        </div>
      }
      extra={
        <span className="sr-only" role="status" aria-live="polite">
          {announcement}
        </span>
      }
    >
      {selected ? (
        <ViewLightCard
          key={selected.light.id}
          light={selected.light}
          now={selected.now}
          level={level}
          controls={selected.controls}
          controlsAreBeside={list.open}
          back={backButton}
          bar={bar}
          onEdit={onEdit}
          onPlace={onPlace}
          drive={
            onDrive && {
              channels,
              names,
              onDrive: (channelIndex) => {
                driven.current = true;
                onDrive(channelIndex);
              },
            }
          }
        />
      ) : several > 0 ? (
        <div className={parts.bar}>
          {backButton}
          <Identity card={{ mark: everyone, wideMark: true, name: name ?? "", status: null }} />
        </div>
      ) : (
        <div className={parts.bar}>
          {count.all === 0 ? (
            <span className={styles.hint}>{t("roomMap:view.lights.empty")}</span>
          ) : (
            <Identity
              card={{
                mark: everyone,
                wideMark: true,
                name: t("roomMap:view.allLights"),
                status:
                  level === null
                    ? { text: t("roomMap:view.hover.off"), tone: "idle" }
                    : {
                        text: [
                          ...(count.on < count.all
                            ? [t("roomMap:view.list.onOf", { on: count.on, total: count.all, percent })]
                            : [t("roomMap:view.hover.on", { percent }), t("roomMap:view.lightCount", { count: count.all })]),
                          ...(count.painted > 0 ? [t("lights:solid.ownColours", { count: count.painted })] : []),
                        ].join(" · "),
                        tone: count.on > 0 ? "live" : "idle",
                      },
                roomy: true,
              }}
            />
          )}
          {/* Said only to someone with Hue: without a bridge there is no area to be empty. */}
          {hue && count.hue === 0 && <div className={styles.note}>{hue.state.kind === "ready" ? <span className={styles.hint}>{t("roomMap:view.lights.noHue")}</span> : <HueAreaNote hue={hue} noteRef={noteRef} />}</div>}
        </div>
      )}
    </DockFrame>
  );
}
