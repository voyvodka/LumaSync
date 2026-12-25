import { type CSSProperties, useRef } from "react";
import { useTranslation } from "react-i18next";

import type { HueChannelPlacement, HueZone } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";
import { clamp, roundTo } from "@/shared/lib/math";
import { useSideScroll } from "@/shared/lib/useSideScroll";

import { hueChannelDotText, hueChannelName } from "../../model/hueChannelLabel";
import { metresToHue } from "../../model/hueChannelPosition";
import { getZoneColor } from "../../model/zoneColor";
import { bottomKeptCenterZ, maxZoneEdgeAt, withCubeEdge, zoneBase, zoneEdge } from "../../model/zoneCube";
import { zoneEdgeBounds } from "../../model/zoneRect";
import { useDragStart } from "../../state/useDragStart";
import { useHeldEdit } from "../../state/useHeldEdit";
import type { CardRender } from "../dock/card";
import { deleteVerb } from "../dock/cardFields";
import type { CardSource } from "../dock/DockCard";
import { Disc } from "../dock/DockParts";
import { ZoneColourPicker } from "../dock/DockSwatches";
import styles from "./HueZoneCard.module.css";

const SHAPE = ["centerX", "centerY", "centerZ", "scaleX", "scaleY", "scaleZ"] as const;

/** A Hue zone: which lights are in it, its colour, and the cube it fills. */
export function HueZoneCard({ zone, source, children }: { zone: HueZone; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { config, zones, channels, actions } = source;
  const zoneIndex = Math.max(0, zones.findIndex((z) => z.id === zone.id));
  const colour = getZoneColor(zone, zoneIndex);
  const cube = ({ centerX, centerY, centerZ, scaleX, scaleY, scaleZ }: HueZone, held?: boolean) =>
    actions.onUpdateHueZone(zone.id, { centerX, centerY, centerZ, scaleX, scaleY, scaleZ }, held);
  // A drag across a field rebuilt the 3D room each step; it is shown held instead and saved once on release.
  const drag = useHeldEdit<HueZone>({
    stored: zone,
    preview: (next) => actions.onPreviewHueZone(zone.id, next),
    // Within float noise: a base turned back into a centre is rarely the same bits.
    same: (held) => SHAPE.every((key) => Math.abs(held[key] - zone[key]) < 1e-9),
    commit: cube,
  });
  const shown = drag.held ?? zone;
  // Pushed down by the ceiling as it grows, it is back on its base when it shrinks again.
  const sizing = useDragStart(shown);

  const room = {
    widthMeters: Math.max(0, config.dimensions.widthMeters),
    depthMeters: Math.max(0, config.dimensions.depthMeters),
    heightMeters: Math.max(0, config.dimensions.heightMeters),
  };
  // `0` before the map loads holds the fields rather than dividing by it.
  const sized = room.widthMeters > 0 && room.depthMeters > 0 && room.heightMeters > 0;
  const bounds = sized ? zoneEdgeBounds(room.widthMeters, room.depthMeters, room.heightMeters) : { min: 0, max: 0 };
  const edge = sized ? zoneEdge(shown, room) : 0;
  // Grown about its middle on the plan, so the far side stops at the nearest wall: `hueZoneRules`
  // refuses `|center| + scale > 1`.
  const maxEdge = sized ? maxZoneEdgeAt(shown, room) : 0;
  // The base, not the centre: a centre's height named no place in the room.
  // Float noise put a zone on the floor at "-0.00 m".
  const base = sized ? Math.max(0, zoneBase(shown, room)) : 0;
  const step = (next: HueZone, held = false) => {
    if (!held || !drag.hold(next)) cube(next, held);
  };

  const highest = Math.max(0, roundTo(room.heightMeters - edge, 2));
  const raisedTo = (metres: number) =>
    withCubeEdge(shown, edge, room, { x: shown.centerX, y: shown.centerY, z: metresToHue(clamp(metres, 0, room.heightMeters - edge) + edge / 2, room.heightMeters) });

  return children({
    id: `zone-${zone.id}`,
    mark: <Disc fill={colour} />,
    name: zone.name || t("roomMap:hueZones.defaultName", { N: String(zoneIndex + 1) }),
    onRename: (name) => actions.onRenameHueZone(zone.id, name),
    status: { text: t("roomMap:view.lightCount", { count: channels.filter((ch) => ch.zoneId === zone.id).length }) },
    quick: [
      {
        key: "lights",
        label: t("roomMap:inspector.hueLightCountLabel"),
        kind: "node",
        span: 4,
        rank: 1,
        node: <ZoneLights channels={channels} zones={zones} zone={zone} colour={colour} onAssign={actions.onAssignChannelToZone} />,
      },
      {
        key: "colour",
        label: t("roomMap:zoneProperties.color"),
        kind: "node",
        span: 1,
        rank: 1,
        node: <ZoneColourPicker value={zone.borderColor} colour={colour} onChange={(borderColor) => actions.onUpdateHueZone(zone.id, { borderColor })} />,
      },
      {
        key: "edge",
        label: t("roomMap:inspector.zoneSizeLabel"),
        hint: t("roomMap:inspector.zoneSizeHint"),
        kind: "number",
        span: 2,
        rank: 1,
        unit: "m",
        // Rounded as shown, so an edge on screen can be typed back; the clamp holds the exact range.
        min: roundTo(bounds.min, 2),
        max: Math.floor(maxEdge * 100) / 100,
        value: edge,
        disabled: !sized,
        testId: "hue-zone-size-input",
        onScrubEnd: () => {
          sizing.end();
          drag.release();
        },
        onCommit: (metres, held) => {
          if (metres === undefined) return;
          const next = clamp(metres, bounds.min, maxEdge);
          const from = sizing.from(held);
          step(withCubeEdge(from, next, room, { x: from.centerX, y: from.centerY, z: bottomKeptCenterZ(from, next, room) }), held);
        },
      },
    ],
    // In 3D the cube itself is raised; seen from straight above it has only this.
    stick: {
      key: "base",
      label: t("roomMap:inspector.zoneHeightLabel"),
      kind: "height",
      span: 2,
      rank: 3,
      value: base,
      min: 0,
      max: highest,
      disabled: !sized || highest <= 0,
      onChange: (metres) => step(raisedTo(metres), true),
      onRelease: drag.release,
      onCancel: drag.cancel,
    },
    more: [
      {
        key: "base",
        label: t("roomMap:inspector.zoneHeightLabel"),
        kind: "number",
        span: 2,
        rank: 3,
        unit: "m",
        min: 0,
        max: highest,
        value: base,
        disabled: !sized,
        testId: "hue-zone-height-input",
        onScrubEnd: drag.release,
        onCommit: (metres, held) => {
          if (metres !== undefined) step(raisedTo(metres), held);
        },
      },
    ],
    verbs: [deleteVerb(t, () => actions.onDeleteHueZone(zone.id))],
    moreVerbs: [],
  });
}

/** Every light of the area as a chip, pressed when it is in the zone. */
function ZoneLights({
  channels,
  zones,
  zone,
  colour,
  onAssign,
}: {
  channels: readonly HueChannelPlacement[];
  /** Every zone of the area, so a light in another one can say which. */
  zones: readonly HueZone[];
  zone: HueZone;
  colour: string;
  /** Moves a light into a zone, or out of every zone for `null`. */
  onAssign: (channelIndex: number, zoneId: string | null) => void;
}) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLDivElement | null>(null);
  const more = useSideScroll(listRef, channels.map((ch) => ch.channelIndex).join(), undefined);
  return (
    <div ref={listRef} className={styles.chips} data-more={more} role="group" aria-label={t("roomMap:inspector.hueLightCountLabel")}>
      {channels.map((ch) => {
        const member = ch.zoneId === zone.id;
        const elsewhereIndex = !member && ch.zoneId ? zones.findIndex((z) => z.id === ch.zoneId) : -1;
        const elsewhere = elsewhereIndex >= 0 ? zones[elsewhereIndex] : undefined;
        const name = hueChannelName(ch, t);
        return (
          <button
            key={ch.channelIndex}
            type="button"
            className={cx(styles.chip, member && styles.member)}
            style={member ? ({ "--ring": colour } as CSSProperties) : undefined}
            aria-label={name}
            aria-pressed={member}
            title={elsewhere ? `${name} · ${t("roomMap:inspector.zoneChipElsewhere", { zone: elsewhere.name })}` : name}
            // A locked light keeps its place; a light joining a zone keeps it too, held to the zone.
            disabled={!!ch.locked}
            data-testid={`hue-zone-chip-${ch.channelIndex}`}
            onClick={() => onAssign(ch.channelIndex, member ? null : zone.id)}
          >
            {hueChannelDotText(ch.channelId)}
            {elsewhere && <span className={styles.elsewhere} style={{ background: getZoneColor(elsewhere, elsewhereIndex) }} aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  );
}
