import { useTranslation } from "react-i18next";

import { shortPortName } from "@/features/device/model/deviceRail";
import { autoScreenKind, monitorOnDesk } from "@/features/room-view/model/furnitureModel";
import { screenHold, screenStyleUnseen } from "@/features/room-view/model/screenHold";
import { FOLLOWED, sharesStand } from "@/features/room-view/model/sharedStand";
import {
  FURNITURE_VARIANTS,
  resolveFurnitureVariant,
  resolveRoomFootprint,
  resolveScreenAspect,
  resolveScreenTilt,
  resolveScreenKind,
  resolveScreenStyle,
  SCREEN_KINDS,
  SCREEN_STYLES_OF,
  type ScreenKind,
  type ScreenStyle,
  resolveScreenRotation,
  screenHeightPerWidth,
  type TvAnchorPlacement,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";
import { formatNumber } from "@/shared/lib/formatNumber";
import { IconTv } from "@/shared/ui/icons";

import { backlightCandidates, backlightOf } from "../../model/backlight";
import { TV_ANCHOR_OBJECT_ID } from "../../model/objectId";
import { standPicked } from "../../model/standEdit";
import { defaultTvMountHeight } from "../../model/roomAware";
import { outsideOutline } from "../../model/roomFootprint";
import { screenOwnName } from "../../model/screenName";
import { hangsAsTv, ownsItsAngle, staysOnKey } from "../../model/screenTurned";
import { TYPE_DOT_COLOR } from "../../model/zoneColor";
import type { CardRender, Field } from "../dock/card";
import { angleField, deleteVerb, lockParts, nextWallVerb, positionFields } from "../dock/cardFields";
import { IconMark } from "../dock/CardParts";
import type { CardSource } from "../dock/DockCard";
import { otherArm, standPanel, STYLE_UNSEEN, useScreenFields } from "./screenFields";

// The worker accepts 0, but a screen centre on the floor is never meant.
const MIN_MOUNT_HEIGHT_M = 0.01;
const AUTO = "auto";
const NO_BACKLIGHT = "none";

/** The screen: how high it hangs, how big it is, and which strip lights the wall behind it. */
export function TvCard({ tv, source, children }: { tv: TvAnchorPlacement; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { config, actions } = source;
  const locked = !!tv.locked;
  const ceiling = config.dimensions.heightMeters;
  const onDesk = monitorOnDesk(config);
  const defaultMount = onDesk?.resting ?? defaultTvMountHeight(ceiling);
  // The room draws a monitor no lower than its desk lets it stand, whatever is stored.
  const lowest = Math.min(onDesk?.lowest ?? MIN_MOUNT_HEIGHT_M, ceiling);
  // A room-height edit can leave an explicit mount above the new ceiling; the
  // worker then rejects the geometry and falls back to legacy sampling.
  const aboveCeiling = tv.mountHeightMeters !== undefined && tv.mountHeightMeters > ceiling;
  const outside = outsideOutline(tv.x + tv.width / 2, tv.y + tv.height / 2, resolveRoomFootprint(config));
  const aspect = resolveScreenAspect(tv.screenAspect);
  const ratio = screenHeightPerWidth(aspect);
  const update = actions.onUpdateTvAnchor;
  const autoKind = autoScreenKind(config);
  const kind = resolveScreenKind(tv.screenKind);
  const styles = SCREEN_STYLES_OF[kind ?? autoKind];
  const style = resolveScreenStyle(tv.screenStyle, kind ?? autoKind);
  const hold = screenHold(config);
  const unseen = hold && screenStyleUnseen(hold);
  // One that stands is turned in the box of its angle.
  const hangs = hangsAsTv(config);

  const strips = config.usbStrips;
  const stripLabel = (strip: UsbStripPlacement) =>
    [source.names.strip(strip), strip.portName && shortPortName(strip.portName)].filter(Boolean).join(" · ");
  const shown = backlightOf({ ...config, tvAnchor: tv });
  const bound = shown?.named ? shown.strip : null;
  const unnamed = { ...config, tvAnchor: { ...tv, backlightStripId: undefined } };
  const guess = backlightOf(unnamed);
  const several = guess ? 0 : backlightCandidates(unnamed).length;
  const autoLabel = guess
    ? t("roomMap:inspector.backlightAuto", { name: stripLabel(guess.strip) })
    : several > 0
      ? t("roomMap:inspector.backlightAutoMany", { count: several })
      : t("roomMap:inspector.backlightAutoNone");
  const lock = lockParts(t, locked, () => actions.onToggleLock(TV_ANCHOR_OBJECT_ID));
  const { size, shape, bend, lean } = useScreenFields({ width: tv.width, aspect, kind: kind ?? autoKind, curve: tv.screenCurve, tilt: resolveScreenTilt(tv), locked, testId: "tv-size", update });
  const oneOfTwo = config.furniture.some((f) => resolveFurnitureVariant(f) === FURNITURE_VARIANTS.MONITOR);

  return children({
    id: TV_ANCHOR_OBJECT_ID,
    mark: (
      <IconMark colour={TYPE_DOT_COLOR.tv}>
        <IconTv />
      </IconMark>
    ),
    name: screenOwnName(tv) ?? t(`roomMap:inspector.screenKind.${kind ?? autoKind}`),
    // A monitor is one of several; a TV is the TV, unless it was named while it was one.
    onRename: locked || ((kind ?? autoKind) === SCREEN_KINDS.TV && !screenOwnName(tv)) ? undefined : (label) => actions.onRename(TV_ANCHOR_OBJECT_ID, label),
    status: aboveCeiling
      ? { text: t("roomMap:inspector.tvAboveCeilingShort"), warn: true, title: t("roomMap:inspector.tvMountHeightAboveCeiling") }
      : outside
        ? { text: t("roomMap:inspector.outsideShape"), warn: true, title: t("roomMap:inspector.outsideShapeHint") }
        : oneOfTwo
        ? { text: t("roomMap:inspector.screenFollowed"), short: t("roomMap:inspector.screenFollowedShort") }
        : { text: `${formatNumber(tv.width, 2)} × ${formatNumber(tv.width * ratio, 2)} m` },
    note: unseen ? t(STYLE_UNSEEN[unseen]) : undefined,
    main: lock.main,
    stick: {
      key: "height",
      label: t("roomMap:inspector.heightLabel"),
      hint: t(onDesk ? "roomMap:inspector.tvMountHeightDeskHint" : "roomMap:inspector.tvMountHeightHint", { metres: formatNumber(defaultMount, 2) }),
      kind: "height",
      value: Math.max(tv.mountHeightMeters ?? defaultMount, lowest),
      min: lowest,
      max: ceiling,
      // Kept as "unset", never written: the default follows the room's height.
      fallback: { inUse: tv.mountHeightMeters === undefined, onRestore: (held) => update({ mountHeightMeters: undefined }, held) },
      disabled: locked,
      onChange: (mountHeightMeters, { held }) => update({ mountHeightMeters }, held),
    },
    quick: [
      size,
      ...(strips.length > 0
        ? ([
            {
              key: "backlight",
              label: t("roomMap:inspector.backlightLabel"),
              hint: t("roomMap:inspector.backlightInfo"),
              kind: "pick",
              span: 3,
              rank: 1,
              value: bound ? bound.stripId : tv.backlightStripId === null ? NO_BACKLIGHT : AUTO,
              shown: bound ? source.names.strip(bound) : undefined,
              disabled: locked,
              testId: "tv-backlight",
              options: [
                { value: AUTO, label: autoLabel },
                ...strips.map((strip) => ({ value: strip.stripId, label: stripLabel(strip) })),
                { value: NO_BACKLIGHT, label: t("roomMap:inspector.backlightNone") },
              ],
              onChange: (next) => update({ backlightStripId: next === AUTO ? undefined : next === NO_BACKLIGHT ? null : next }),
            },
          ] satisfies Field[])
        : []),
      shape,
      // One that hangs faces out of its wall, and stands nowhere else.
      ...(!ownsItsAngle(config) ? [] : [{ ...angleField(t, resolveScreenRotation(tv), locked, (rotation, held) => update({ rotation }, held), hangs ? undefined : actions.onRotate), rank: 1 as const }]),
    ],
    more: [
      {
        key: "kind",
        label: t("roomMap:inspector.screenKindLabel"),
        caption: kind ? undefined : t("roomMap:inspector.screenKindAutoLabel"),
        kind: "pick",
        span: 3,
        rank: 3,
        value: kind ?? AUTO,
        shown: kind ? undefined : t(`roomMap:inspector.screenKind.${autoKind}`),
        disabled: locked,
        options: [
          { value: AUTO, label: t("roomMap:inspector.screenKindAuto", { kind: t(`roomMap:inspector.screenKind.${autoKind}`) }) },
          ...Object.values(SCREEN_KINDS).map((k) => ({ value: k, label: t(`roomMap:inspector.screenKind.${k}`) })),
        ],
        onChange: (next) => update({ screenKind: next === AUTO ? undefined : (next as ScreenKind) }),
      },
      {
        key: "style",
        label: t("roomMap:inspector.screenStyleLabel"),
        kind: "pick",
        span: 3,
        rank: 3,
        value: style,
        disabled: locked,
        testId: "tv-style",
        options: styles.map((value) => ({ value, label: t(`roomMap:inspector.screenStyle.${value}`) })),
        // The kind's own is stored as nothing, so a room put back as it was reads as one never touched.
        ...((kind ?? autoKind) === SCREEN_KINDS.MONITOR ? standPanel(t, styles, style) : {}),
        onChange: (next) => {
          const screenStyle = next === styles[0] ? undefined : (next as ScreenStyle);
          if (sharesStand(style) && sharesStand(screenStyle)) actions.onUpdateStands(standPicked(config, FOLLOWED, screenStyle));
          else update({ screenStyle });
        },
      },
      ...otherArm(t, source, FOLLOWED, style, locked),
      bend,
      // A TV on its feet or its wall leans nowhere.
      ...((kind ?? autoKind) === SCREEN_KINDS.MONITOR ? [lean] : []),
      ...positionFields(t, tv, locked, (to, held) => actions.onMoveObject(TV_ANCHOR_OBJECT_ID, to.x ?? tv.x, to.y ?? tv.y, held)),
    ],
    verbs: [...(hangs ? [nextWallVerb(t, actions.onRotate, locked, !staysOnKey(config))] : []), deleteVerb(t, () => actions.onDelete(TV_ANCHOR_OBJECT_ID), locked)],
    moreVerbs: lock.verbs,
  });
}
