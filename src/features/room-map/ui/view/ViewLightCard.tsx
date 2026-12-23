import type { MouseEvent } from "react";
import { useTranslation } from "react-i18next";

import type { HueChannelPlacement } from "@/shared/contracts/roomMap";
import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { IconLed, IconTv } from "@/shared/ui/icons";

import type { ViewLight } from "../../model/viewLights";
import { TYPE_DOT_COLOR } from "../../model/zoneColor";
import type { UsbStripConnectionStatus } from "../../state/useUsbStripStatus";
import type { Card } from "../dock/card";
import { driveMain } from "../dock/cardFields";
import { IconMark, Identity, MainButton } from "../dock/CardParts";
import parts from "../dock/CardParts.module.css";
import { IconBack, IconIdentify } from "../dock/dockIcons";
import { Disc } from "../dock/DockParts";
import { DecorGlyph } from "../objects/DecorGlyph";
import { type Blink, blinkMain } from "./hueBlink";
import styles from "./ViewLightCard.module.css";
import { useViewLightFacts } from "./viewLightLabel";

export interface ViewLightCardProps {
  light: ViewLight;
  /** How it reads now: the bridge for a Hue light, the strip for a strip or a screen's backlight. */
  connection?: UsbStripConnectionStatus;
  port?: string | null;
  /** How bright the room's lights are, 0–1; null while they are off. */
  level: number | null;
  /** A Hue light blinks through the bridge; a strip, or a screen through its backlight, flashes white.
   *  A house light has none: nothing here drives it. */
  blink: Blink | null;
  onBack: (event: MouseEvent<HTMLButtonElement>) => void;
  onEdit: () => void;
  /** A house light's own action: the shown area's Hue lights, one of which takes its place. */
  drive?: { channels: readonly HueChannelPlacement[]; onDrive: (channelIndex: number) => void };
}

/** One light, opened from the row or from the room, in the editor's own card: what it is and how it
 *  stands, a way to find it in the room, and the way to its place in Edit. */
export function ViewLightCard({ light, connection, port = null, level, blink, onBack, onEdit, drive }: ViewLightCardProps) {
  const { t } = useTranslation();
  const facts = useViewLightFacts()(light);
  const main = light.kind === "decor" ? drive && driveMain(t, drive.channels, drive.onDrive) : blink && blinkMain(blink, t, <IconIdentify />);

  const status = (): Card["status"] => {
    if (light.ghost) return { text: t("roomMap:inspector.hueGhostShort"), warn: true };
    if (blink?.failure) return { text: t("roomMap:view.blinkFailed"), warn: true, title: blink.failure };
    if (light.kind === "decor") return { text: facts };
    // What stops it comes first, since a narrow card cuts the line's end.
    const away =
      connection === "unlinked"
        ? t("roomMap:inspector.usbNoPort")
        : connection === "disconnected"
          ? t("roomMap:inspector.usbConnectionDisconnected")
          : null;
    const now = away ?? (level === null ? t("roomMap:view.hover.off") : t("roomMap:view.hover.on", { percent: Math.round(level * 100) }));
    return {
      text: [now, light.kind === "usb" ? port : facts].filter(Boolean).join(" · "),
      tone: connection === undefined || connection === "unknown" ? undefined : connection === "connected" ? "live" : "idle",
    };
  };

  return (
    <div className={parts.bar}>
      <div className={styles.back}>
        <IconButton className={parts.icon} label={t("roomMap:view.back")} icon={<IconBack />} data-dock-first="" data-testid="view-card-back" onClick={onBack} />
      </div>
      <div className={styles.who}>
        <Identity
          card={{
            mark:
              light.kind === "decor" ? (
                <IconMark>
                  <DecorGlyph />
                </IconMark>
              ) : light.kind === "hue" ? (
                <Disc ghost={light.ghost} />
              ) : (
                <IconMark colour={light.kind === "tv" ? TYPE_DOT_COLOR.tv : TYPE_DOT_COLOR.usb}>{light.kind === "tv" ? <IconTv /> : <IconLed />}</IconMark>
              ),
            name: light.name,
            status: status(),
          }}
        />
      </div>
      {blink?.failure && (
        <p className={styles.why} role="status">
          {blink.failure}
        </p>
      )}
      <div className={parts.tail}>
        {main && <MainButton main={main} />}
        <MainButton main={{ label: t("roomMap:view.edit"), testId: "view-card-edit", onPress: onEdit }} />
      </div>
    </div>
  );
}
