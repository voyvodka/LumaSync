import { useTranslation } from "react-i18next";

import { FIXTURE_ORDER, type LampFamily, ONE_SIDED } from "@/features/room-view/model/lampFamily";
import { type HueChannelPlacement, resolveHueFacing, resolveHueFixture } from "@/shared/contracts/roomMap";
import { isDevice } from "@/features/room-view/model/deviceLooks";
import { formatNumber } from "@/shared/lib/formatNumber";
import { clamp } from "@/shared/lib/math";

import { shownAngle } from "../../model/carryLanding";
import { brandOf } from "../../model/brandLamps";
import { furnitureName } from "../../model/furnitureName";
import { hueChannelDotText, hueChannelIdLabel } from "../../model/hueChannelLabel";
import {
  hueToMetres,
  hueToPlanMetres,
  metresToHue,
  moveHueChannelToWorld,
  planMetresToHue,
  resolveHueChannelWorld,
  setHueChannelWorldZ,
} from "../../model/hueChannelPosition";
import { autoHueFacing } from "../../model/hueFacing";
import { HANGING_FIXTURES, hangHeight, isHung } from "../../model/hueHang";
import { cubesOf, isPartlyIn, lampZRange, reachDown, turnAngle } from "../../model/hueLamps";
import { lightStopped } from "../../model/innerStop";
import { isLampApart, lampSpots } from "../../model/lampTogether";
import { lightHeightMetres, pieceUnder, SITTING_METRES } from "../../model/lightSeat";
import { hueChannelObjectId } from "../../model/objectId";
import { getZoneColor } from "../../model/zoneColor";
import { canLook } from "../../state/lampsOnScreen";
import { useHeldEdit } from "../../state/useHeldEdit";
import { NO_LIGHT, stripWordOf } from "../../state/useUsbStripStatus";
import type { CardRender, Field, HeightStop } from "../dock/card";
import { angleField, deleteVerb, lockParts, positionFields, rotateVerb } from "../dock/cardFields";
import styles from "../dock/CardParts.module.css";
import type { CardSource } from "../dock/DockCard";
import { IconIdentify, IconOnScreen } from "../dock/dockIcons";
import { IconHang, IconTogether } from "../dock/menuIcons";
import { Disc } from "../dock/DockParts";
import { FAMILY_KEY } from "../view/viewLightLabel";
import { LAMP_GRID_PX, LampGrid } from "./LampGrid";
import { ModelGrid, modelGridWidth } from "./ModelGrid";
import { lampPicture, stylePicture } from "./pictures";
import { blinkMain, blinkStatus } from "../view/hueBlink";

const AUTO = "auto";
const NO_ZONE = "none";
const PARTLY = "partly";
const wrapDegrees = (degrees: number) => ((degrees % 360) + 360) % 360;
const same = (a: number, b: number) => Math.abs(a - b) < 1e-9;

/** A Hue light, or a lamp of another brand, which is in no zone and can go: its height and zone in the bar, and the one
 *  thing asked of it most, which one it is. */
export function HueChannelCard({ channel, source, children }: { channel: HueChannelPlacement; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { config, zones, areaChannels, liveChannelIds, hueBridgeStatus, lampFamilies, actions, blinkOf, onSetOnScreen } = source;
  const { channelIndex, channelId } = channel;
  const own = brandOf(channel);
  const now = own && (own.lightId === undefined ? NO_LIGHT : source.nowOf(own.lightId));
  const { widthMeters, depthMeters, heightMeters } = config.dimensions;
  const id = hueChannelObjectId(channelIndex);
  const locked = !!channel.locked;
  const world = resolveHueChannelWorld(channel, config.zones);
  const worldZ = metresToHue(lightHeightMetres(channel, config), heightMeters);
  const drag = useHeldEdit<{ x: number; y: number; z: number }>({
    stored: channel,
    preview: (next) => {
      if (!next) return actions.onPreviewHueChannel(channelIndex, null);
      const moved = moveHueChannelToWorld(channel, zones, next.x, next.y);
      return actions.onPreviewHueChannel(channelIndex, next.z === worldZ ? moved : setHueChannelWorldZ(moved, zones, next.z));
    },
    same: (held) => same(held.x, world.x) && same(held.y, world.y) && same(held.z, worldZ),
    commit: (held) => {
      if (!same(held.x, world.x) || !same(held.y, world.y)) actions.onMoveObject(id, held.x, held.y);
      if (!same(held.z, worldZ)) actions.onHueChannelHeightChange(channelIndex, held.z);
    },
  });
  const facingStored = resolveHueFacing(channel);
  // Each step saved rebuilt the room, and turning a light stuttered: held like the position.
  const turn = useHeldEdit<{ facing: number | undefined }>({
    stored: channel,
    preview: (next) => actions.onPreviewHueChannel(channelIndex, next && { ...channel, facing: next.facing }),
    same: (held) => held.facing === facingStored,
    commit: (held) => actions.onUpdateHueChannel(channelIndex, held),
  });
  const at = drag.held ?? { x: world.x, y: world.y, z: worldZ };
  const plan = hueToPlanMetres(at, widthMeters, depthMeters);

  const range = lampZRange(channel, config.zones, config);
  const metres = (z: number) => hueToMetres(z, heightMeters);
  const down = reachDown(channel, config);
  const toZ = (m: number) => clamp(metresToHue(m, heightMeters), range.min, range.max);
  const height = metres(clamp(at.z, range.min, range.max));
  const setHeight = (m: number) => actions.onHueChannelHeightChange(channelIndex, toZ(m));

  const fixture = resolveHueFixture(channel);
  const bridgeFixture = lampFamilies.get(channelIndex) ?? null;
  const drawnAs = fixture ?? bridgeFixture ?? "bulb";
  /** Where `family` hangs, or null when it stands or its zone stops short of there. */
  const hangsFor = (family: LampFamily) => {
    const to = hangHeight(family, heightMeters);
    return to !== null && metresToHue(to, heightMeters) <= range.max + 0.005 ? to : null;
  };
  const hangsAt = hangsFor(drawnAs);
  const hung = hangsAt !== null && isHung(drawnAs, height, heightMeters);
  // A lamp made to hang goes to the ceiling even over a table; any other stands on what is under it.
  const seat = HANGING_FIXTURES.has(drawnAs) ? null : pieceUnder(config, plan.x, plan.y);
  const seatName = seat && furnitureName(seat.item, t);
  const stop: HeightStop | undefined =
    seat && seatName
      ? {
          label: seatName,
          title: t("roomMap:inspector.hueSeatOn", { name: seatName }),
          at: seat.top + down,
          on: height - down >= seat.top - 0.02 && height - down - seat.top <= SITTING_METRES,
          onPress: () => setHeight(seat.top + down),
        }
      : hangsAt !== null
        ? {
            label: hung ? t("roomMap:inspector.hueHung") : t("roomMap:inspector.hueHangShort"),
            title: hung ? t("roomMap:inspector.hueHung") : t("roomMap:inspector.hueHang"),
            at: hangsAt,
            on: hung,
            onPress: () => setHeight(hangsAt),
          }
        : undefined;

  const unread = channelId != null && liveChannelIds === null;
  const ghost = channelId != null && liveChannelIds !== null && !liveChannelIds.has(channelId);
  const bridgeChannel = channelId == null ? undefined : areaChannels.find((c) => c.channelId === channelId);
  const [cube] = cubesOf(channel);
  const zoneIndex = cube ? zones.findIndex((z) => z.id === cube) : -1;
  const zone = zones[zoneIndex];
  const partly = zone !== undefined && isPartlyIn(channel, zone.id);
  const limit = range.zone && Math.abs(range.zone.scaleZ) < 1 ? range.zone : null;
  const blink = blinkOf({ id, lightIds: bridgeChannel?.lightIds ?? [], ghost, unread, ...(now && { now }) });
  const lock = lockParts(t, locked, () => actions.onToggleLock(id));
  const online = (now?.status ?? hueBridgeStatus) === "connected";
  const word = now && stripWordOf(now);
  const band =
    at.z <= -0.34 ? t("roomMap:inspector.hueHeightFloor") : at.z >= 0.34 ? t("roomMap:inspector.hueHeightCeiling") : t("roomMap:inspector.hueHeightEye");

  const lies = turnAngle(channel, drawnAs, config);
  const isPiece = isDevice(drawnAs);
  const facing: Field = isPiece
    ? angleField(t, wrapDegrees((facingStored ?? autoHueFacing(channel, config)) + 180), locked, (angle, held) => angle !== undefined && actions.onUpdateHueChannel(channelIndex, { facing: wrapDegrees(angle + 180) }, undefined, held), actions.onRotate)
    : lies !== null
    ? angleField(t, shownAngle(lies), locked, (angle, held) => angle !== undefined && actions.onTurnHueLamp(channelIndex, angle, held))
    : ONE_SIDED.has(drawnAs)
    ? {
        key: "facing",
        label: t("roomMap:inspector.hueFacingLabel"),
        hint: t("roomMap:inspector.hueFacingInfo", { degrees: autoHueFacing(channel, config) }),
        kind: "number",
        span: 2,
        rank: 3,
        unit: "°",
        decimals: 0,
        step: 15,
        min: 0,
        max: 359,
        normalize: wrapDegrees,
        optional: true,
        value: turn.held ? turn.held.facing : facingStored,
        placeholder: String(autoHueFacing(channel, config)),
        disabled: locked,
        onCommit: (next, held) => {
          if (!held || !turn.hold({ facing: next })) actions.onUpdateHueChannel(channelIndex, { facing: next }, undefined, held);
        },
        onScrubEnd: turn.release,
      }
    : {
        key: "facing",
        label: t("roomMap:inspector.hueFacingLabel"),
        kind: "node",
        span: 2,
        rank: 3,
        node: <span className={styles.plain}>{t("roomMap:inspector.hueFacingAll")}</span>,
      };

  const stances = [
    { value: "standing", name: t("roomMap:inspector.barStance.standing"), picture: lampPicture("playBar") },
    { value: "lying", name: t("roomMap:inspector.barStance.lying"), picture: stylePicture("barLying") },
  ] as const;

  return children({
    id,
    mark: (
      <Disc fill="rgb(255 255 255 / 80%)" ring={zone && getZoneColor(zone, zoneIndex)} ghost={ghost}>
        {!own && hueChannelDotText(channelId)}
      </Disc>
    ),
    name: source.names.lamp(channel),
    onRename: locked ? undefined : (label) => actions.onRename(id, label),
    status:
      blinkStatus(blink, t) ??
      (now
        ? { text: word ? t(word) : "", tone: now.status === "unknown" ? undefined : now.away ? "idle" : "live" }
        : ghost
        ? { text: t("roomMap:inspector.hueGhostShort"), warn: true, title: t("roomMap:inspector.hueChannelGhostNote") }
        : channelId == null
          ? { text: t("roomMap:inspector.hueChannelUnresolved"), warn: true }
          : {
              text: [
                hueBridgeStatus === "unknown" ? null : online ? t("roomMap:inspector.usbConnectedFallback") : t("roomMap:inspector.usbConnectionDisconnected"),
                bridgeChannel && t("roomMap:view.lightCount", { count: bridgeChannel.lightCount }),
              ]
                .filter(Boolean)
                .join(" · "),
              tone: hueBridgeStatus === "unknown" ? undefined : online ? "live" : "idle",
              title: hueChannelIdLabel(channelId) ?? undefined,
            }),
    main: lock.main ?? blinkMain(blink, t, <IconIdentify />),
    lead:
      onSetOnScreen && canLook(channel) && !ghost
        ? { key: "onScreen", word: t("hue:look.set"), label: t("hue:look.setWhere"), icon: <IconOnScreen />, disabled: !online, onPress: () => onSetOnScreen(channel) }
        : undefined,
    stick: {
      key: "height",
      label: t("roomMap:inspector.heightLabel"),
      hint: limit
        ? t("roomMap:inspector.hueHeightZoneLimit", { name: limit.name, min: formatNumber(metres(range.min), 2), max: formatNumber(metres(range.max), 2) })
        : undefined,
      kind: "height",
      value: height,
      min: metres(range.min),
      max: metres(range.max),
      disabled: locked || range.max <= range.min,
      valueText: t("roomMap:inspector.hueHeightValueText", { metres: formatNumber(height, 2), label: band }),
      stop,
      onChange: (m, { held, typed }) => {
        const z = toZ(m);
        if (typed || !drag.hold({ ...at, z })) actions.onHueChannelHeightChange(channelIndex, z, held);
      },
      onRelease: drag.release,
      onCancel: drag.cancel,
    },
    quick: own ? [] : [
      {
        key: "zone",
        label: t("roomMap:inspector.hueZoneLabel"),
        kind: "pick",
        span: 3,
        rank: 1,
        value: partly ? PARTLY : (zone?.id ?? NO_ZONE),
        disabled: locked || zones.length === 0,
        options: [
          ...(partly && zone ? [{ value: PARTLY, label: t("roomMap:inspector.zonePartly", { zone: zone.name }), mark: <Disc ring={getZoneColor(zone, zoneIndex)} /> }] : []),
          { value: NO_ZONE, label: t("roomMap:hueZones.unassignedTitle"), mark: <Disc /> },
          ...zones.map((z, i) => ({ value: z.id, label: z.name, mark: <Disc fill={getZoneColor(z, i)} /> })),
        ],
        onChange: (next) => next !== PARTLY && actions.onAssignChannelToZone(channelIndex, next === NO_ZONE ? null : next),
      },
    ],
    more: [
      {
        key: "model",
        label: t("roomMap:inspector.modelLabel"),
        caption: fixture || own ? undefined : t("roomMap:inspector.modelAutoLabel"),
        hint: own ? undefined : t("roomMap:inspector.hueModelInfo"),
        kind: "pick",
        span: 3,
        rank: 3,
        value: fixture ?? (own ? drawnAs : AUTO),
        shown: t(FAMILY_KEY[drawnAs]),
        disabled: locked,
        options: [
          ...(own
            ? []
            : [
                {
                  value: AUTO,
                  label: bridgeFixture ? t("roomMap:inspector.modelAuto", { model: t(FAMILY_KEY[bridgeFixture]) }) : t("roomMap:inspector.hueModelAutoUnknown"),
                },
              ]),
          ...FIXTURE_ORDER.map((value) => ({ value, label: t(FAMILY_KEY[value]) })),
        ],
        panel: (pick) => <LampGrid picked={fixture ?? (own ? drawnAs : null)} said={bridgeFixture} isSaid={!own} onPick={(look) => pick(look ?? AUTO)} />,
        panelWidth: LAMP_GRID_PX,
        onChange: (next) => {
          const picked = next === AUTO ? undefined : (next as LampFamily);
          const family = picked ?? bridgeFixture ?? "bulb";
          // A lamp picked to hang goes up to where it hangs, unless it is there already.
          const to = HANGING_FIXTURES.has(family) ? hangsFor(family) : null;
          actions.onUpdateHueChannel(channelIndex, { fixture: picked }, to === null || isHung(family, height, heightMeters) ? undefined : toZ(to));
        },
      },
      ...(drawnAs === "playBar"
        ? [
            {
              key: "stance",
              label: t("roomMap:inspector.barStanceLabel"),
              kind: "pick",
              span: 2,
              rank: 3,
              value: channel.lying ? "lying" : "standing",
              disabled: locked,
              testId: "bar-stance",
              options: stances.map(({ value, name }) => ({ value, label: name })),
              panel: (pick) => <ModelGrid models={stances} picked={channel.lying ? "lying" : "standing"} onPick={(next) => pick(next ?? "standing")} />,
              panelWidth: modelGridWidth(stances.length),
              onChange: (next) => actions.onUpdateHueChannel(channelIndex, { lying: next === "lying" ? true : undefined }),
            } satisfies Field,
          ]
        : []),
      facing,
      ...positionFields(
        t,
        plan,
        locked,
        (to, held) => {
          // Shown on the way where it lands.
          const next = lightStopped(channel, planMetresToHue(to.x ?? plan.x, to.y ?? plan.y, widthMeters, depthMeters), config);
          if (!held || !drag.hold({ ...at, x: next.x, y: next.y })) actions.onMoveObject(id, next.x, next.y, held);
        },
        { bounds: { x: widthMeters, y: depthMeters }, onScrubEnd: drag.release },
      ),
    ],
    verbs: [
      ...(lies === null ? [] : [rotateVerb(t, actions.onRotate, locked)]),
      ...(own ? [deleteVerb(t, () => actions.onDelete(id), locked)] : []),
    ],
    moreVerbs: [
      ...(isLampApart(lampSpots(channel, config), drawnAs)
        ? [{ key: "together", label: t("roomMap:inspector.hueTogether"), icon: <IconTogether />, disabled: locked, onPress: () => actions.onBringLampTogether(channelIndex, drawnAs) }]
        : []),
      ...(seat && !hung && hangsAt !== null
        ? [{ key: "hang", label: t("roomMap:inspector.hueHang"), icon: <IconHang />, disabled: locked, onPress: () => setHeight(hangsAt) }]
        : []),
      ...lock.verbs,
    ],
  });
}
