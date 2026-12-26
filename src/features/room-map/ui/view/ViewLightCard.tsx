import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { HueChannelPlacement } from "@/shared/contracts/roomMap";
import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { IconHouseLight, IconLed } from "@/shared/ui/icons";

import type { LightNames } from "../../model/lightNames";
import type { ViewLight } from "../../model/viewLights";
import { TYPE_DOT_COLOR } from "../../model/zoneColor";
import { awayWordOf, type LightNow } from "../../state/useUsbStripStatus";
import type { Card, Main } from "../dock/card";
import { driveMain } from "../dock/cardFields";
import { IconMark, Identity, MainButton } from "../dock/CardParts";
import parts from "../dock/CardParts.module.css";
import { IconIdentify, IconOnScreen } from "../dock/dockIcons";
import { Disc } from "../dock/DockParts";
import { blinkMain, blinkStatus } from "./hueBlink";
import type { LightControls } from "./useLightControls";
import styles from "./ViewLightCard.module.css";
import { useViewLightFacts } from "./viewLightLabel";

export interface ViewLightCardProps {
  light: ViewLight;
  /** How it is now: the area for a Hue light, the strip's own light for a strip. */
  now?: LightNow;
  /** How bright the room's lights are, 0–1; null while they are off. */
  level: number | null;
  /** A house light has none: nothing here drives it. */
  controls: LightControls | null;
  /** The list is open, and has them under it. */
  controlsAreBeside: boolean;
  back: ReactNode;
  bar?: ReactNode;
  onEdit?: () => void;
  onPlace?: () => void;
  /** A house light's own action: the shown area's Hue lights, one of which takes its place. */
  drive?: { channels: readonly HueChannelPlacement[]; names: LightNames; onDrive: (channelIndex: number) => void };
}

/** One light, picked in the room or in the list, in the editor's own card: what it is and how it stands, what can be
 *  done with it, and the way to its place in Edit. */
export function ViewLightCard({ light, now, level, controls, controlsAreBeside, back, bar, onEdit, onPlace, drive }: ViewLightCardProps) {
  const { t } = useTranslation();
  const facts = useViewLightFacts()(light);
  const blink = controlsAreBeside ? null : (controls?.blink ?? null);
  const turn = controlsAreBeside ? null : (controls?.turn ?? null);

  const onScreen = controlsAreBeside ? null : (controls?.onScreen ?? null);

  const main = (): Main | null | undefined => {
    if (light.kind === "decor") return drive && driveMain(t, drive.channels, drive.names, drive.onDrive);
    // Switched off it cannot be seen to blink: first it is turned on.
    if (turn?.on === false) return { label: t("shell:notices.actions.turnOn"), disabled: turn.busy, title: turn.hint ?? undefined, testId: "view-card-on", onPress: () => turn.onChange(true) };
    return blink && blinkMain(blink, t, <IconIdentify />);
  };

  /** `null` until the lights are read. */
  const standing = (): string | null => {
    if (now?.status === "unknown") return null;
    const away = now && awayWordOf(now);
    if (away) return t(away);
    if (level === null) return t("roomMap:view.hover.off");
    return now?.word ? t(now.word) : t("roomMap:view.hover.on", { percent: Math.round(level * 100) });
  };

  const status = (): Card["status"] => {
    if (light.ghost) return { text: t("roomMap:inspector.hueGhostShort"), warn: true };
    const failed = blinkStatus(blink, t);
    if (failed) return failed;
    if (light.kind === "decor") return { text: facts };
    // What stops it comes first, since a narrow card cuts the line's end.
    return {
      text: [standing(), light.kind === "usb" ? now?.port : facts].filter(Boolean).join(" · "),
      tone: now === undefined || now.status === "unknown" ? undefined : now.away ? "idle" : "live",
    };
  };

  const first = main();
  return (
    <div className={parts.bar}>
      {back}
      <div className={styles.who} data-with-bar={bar ? "" : undefined}>
        <Identity
          card={{
            mark:
              light.kind === "decor" ? (
                <IconMark>
                  <IconHouseLight />
                </IconMark>
              ) : light.kind === "hue" ? (
                <Disc ghost={light.ghost} />
              ) : (
                <IconMark colour={TYPE_DOT_COLOR.usb}>
                  <IconLed />
                </IconMark>
              ),
            name: light.name,
            status: status(),
          }}
        />
      </div>
      {bar}
      {blink?.failure && (
        <p className={styles.why} role="status">
          {blink.failure}
        </p>
      )}
      <div className={parts.tail}>
        {onScreen && <IconButton className={parts.icon} label={t("hue:look.setWhere")} icon={<IconOnScreen />} disabled={onScreen.blocked} onClick={onScreen.onPress} data-testid="view-card-on-screen" />}
        {first && <MainButton main={first} />}
        {onPlace && <MainButton main={{ label: t("roomMap:view.list.place"), testId: "view-card-place", onPress: onPlace }} />}
        {onEdit && <MainButton main={{ label: t("roomMap:view.edit"), testId: "view-card-edit", onPress: onEdit }} />}
      </div>
    </div>
  );
}
