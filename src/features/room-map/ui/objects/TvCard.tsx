import { useTranslation } from "react-i18next";

import { shortPortName } from "@/features/device/model/deviceRail";
import type { TranslationKey } from "@/features/i18n/catalogue";
import { setPreference, usePreference } from "@/features/persistence/preferences";
import { autoScreenKind, monitorOnDesk } from "@/features/room-view/model/furnitureModel";
import { screenHold, screenStyleUnseen } from "@/features/room-view/model/screenHold";
import {
  resolveRoomFootprint,
  resolveScreenAspect,
  resolveScreenKind,
  resolveScreenStyle,
  SCREEN_ASPECTS,
  SCREEN_KINDS,
  SCREEN_STYLES_OF,
  type ScreenAspect,
  type ScreenKind,
  type ScreenStyle,
  screenHeightPerWidth,
  type TvAnchorPlacement,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";
import { roundTo } from "@/shared/lib/math";
import { IconTv } from "@/shared/ui/icons";

import { backlightBinding, isBacklightStrip } from "../../model/backlight";
import { TV_ANCHOR_OBJECT_ID } from "../../model/objectId";
import { defaultTvMountHeight } from "../../model/roomAware";
import { outsideOutline } from "../../model/roomFootprint";
import { screenDiagonal, type SizeUnit, SIZE_UNITS, widthForDiagonal } from "../../model/screenSize";
import { TYPE_DOT_COLOR } from "../../model/zoneColor";
import type { CardRender, Field } from "../dock/card";
import { deleteVerb, lockParts, positionFields } from "../dock/cardFields";
import { IconMark } from "../dock/CardParts";
import type { CardSource } from "../dock/DockCard";

// The worker accepts 0, but a screen centre on the floor is never meant.
const MIN_MOUNT_HEIGHT_M = 0.01;
const AUTO = "auto";
const NO_BACKLIGHT = "none";

const SCREEN_KIND_LABEL = {
  tv: "roomMap:inspector.screenKind.tv",
  monitor: "roomMap:inspector.screenKind.monitor",
} as const satisfies Record<ScreenKind, TranslationKey>;

const SCREEN_STYLE_LABEL = {
  feet: "roomMap:inspector.screenStyle.feet",
  plate: "roomMap:inspector.screenStyle.plate",
  frame: "roomMap:inspector.screenStyle.frame",
  column: "roomMap:inspector.screenStyle.column",
  disc: "roomMap:inspector.screenStyle.disc",
  arm: "roomMap:inspector.screenStyle.arm",
} as const satisfies Record<ScreenStyle, TranslationKey>;

/** What a picked style waits for, where the room draws the screen without it. */
const STYLE_UNSEEN: Partial<Record<ScreenStyle, TranslationKey>> = {
  plate: "roomMap:inspector.screenStyleUnseen.plate",
  disc: "roomMap:inspector.screenStyleUnseen.disc",
  arm: "roomMap:inspector.screenStyleUnseen.arm",
};

/** The screen: how high it hangs, how big it is, and which strip lights the wall behind it. */
export function TvCard({ tv, source, children }: { tv: TvAnchorPlacement; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { config, actions } = source;
  const sizeUnit = usePreference("roomMapScreenUnit");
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
  // The centre stays put: Hue sampling and a backlight strip both read the screen from it.
  const resize = (width: number, more: Partial<TvAnchorPlacement> = {}) => update({ ...more, width, x: tv.x - (width - tv.width) / 2 });
  const unit = SIZE_UNITS[sizeUnit];
  const otherUnit: SizeUnit = sizeUnit === "inch" ? "cm" : "inch";
  const autoKind = autoScreenKind(config);
  const kind = resolveScreenKind(tv.screenKind);
  const styles = SCREEN_STYLES_OF[kind ?? autoKind];
  const style = resolveScreenStyle(tv.screenStyle, kind ?? autoKind);
  const hold = screenHold(config);
  const unseen = hold && screenStyleUnseen(hold) ? STYLE_UNSEEN[style] : undefined;

  const strips = config.usbStrips;
  const stripLabel = (strip: UsbStripPlacement) =>
    [t("roomMap:objectPanel.ledLabel", { count: String(strip.ledCount) }), strip.portName && shortPortName(strip.portName)].filter(Boolean).join(" · ");
  const near = strips.filter((strip) => isBacklightStrip(strip, { tvAnchor: { ...tv, backlightStripId: undefined }, usbStrips: strips }));
  const binding = backlightBinding({ tvAnchor: tv, usbStrips: strips });
  const bound = binding === "none" || binding === "near" ? null : binding.strip;
  const autoLabel =
    near.length > 1
      ? t("roomMap:inspector.backlightAutoMany", { count: near.length })
      : near[0]
        ? t("roomMap:inspector.backlightAuto", { name: stripLabel(near[0]) })
        : t("roomMap:inspector.backlightAutoNone");
  const lock = lockParts(t, locked, () => actions.onToggleLock(TV_ANCHOR_OBJECT_ID));

  return children({
    id: TV_ANCHOR_OBJECT_ID,
    mark: (
      <IconMark colour={TYPE_DOT_COLOR.tv}>
        <IconTv />
      </IconMark>
    ),
    name: t(SCREEN_KIND_LABEL[kind ?? autoKind]),
    status: aboveCeiling
      ? { text: t("roomMap:inspector.tvAboveCeilingShort"), warn: true, title: t("roomMap:inspector.tvMountHeightAboveCeiling") }
      : outside
        ? { text: t("roomMap:inspector.outsideShape"), warn: true, title: t("roomMap:inspector.outsideShapeHint") }
        : { text: `${roundTo(tv.width, 2).toFixed(2)} × ${roundTo(tv.width * ratio, 2).toFixed(2)} m` },
    note: unseen && t(unseen),
    main: lock.main,
    quick: [
      {
        key: "height",
        label: t("roomMap:inspector.heightLabel"),
        hint: t(onDesk ? "roomMap:inspector.tvMountHeightDeskHint" : "roomMap:inspector.tvMountHeightHint", { metres: defaultMount.toFixed(2) }),
        kind: "height",
        span: 4,
        narrow: 3,
        wide: 5,
        rank: 1,
        value: Math.max(tv.mountHeightMeters ?? defaultMount, lowest),
        min: lowest,
        max: ceiling,
        // Kept as "unset", never written: the default follows the room's height.
        fallback: { inUse: tv.mountHeightMeters === undefined, onRestore: (held) => update({ mountHeightMeters: undefined }, held) },
        disabled: locked,
        onChange: (mountHeightMeters, { held }) => update({ mountHeightMeters }, held),
      },
      {
        key: "size",
        label: t("roomMap:inspector.screenSizeLabel"),
        kind: "number",
        span: 2,
        rank: 1,
        unit: sizeUnit === "inch" ? "″" : "cm",
        unitSwitch: {
          label: t(otherUnit === "inch" ? "roomMap:inspector.screenSizeToInch" : "roomMap:inspector.screenSizeToCm"),
          onPress: () => void setPreference("roomMapScreenUnit", otherUnit),
        },
        decimals: 0,
        step: 1,
        min: unit.min,
        max: unit.max,
        value: screenDiagonal(tv.width, ratio, sizeUnit),
        disabled: locked,
        testId: "tv-size",
        onCommit: (diagonal) => diagonal !== undefined && resize(widthForDiagonal(diagonal, ratio, sizeUnit)),
      },
      ...(strips.length > 0
        ? ([
            {
              key: "backlight",
              label: t("roomMap:inspector.backlightLabel"),
              hint: t("roomMap:inspector.backlightInfo"),
              kind: "pick",
              span: 3,
              rank: 1,
              value: bound ? bound.stripId : binding === "none" ? NO_BACKLIGHT : AUTO,
              shown: bound ? t("roomMap:objectPanel.ledLabel", { count: String(bound.ledCount) }) : undefined,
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
      {
        key: "aspect",
        label: t("roomMap:inspector.screenAspectLabel"),
        kind: "pick",
        span: 2,
        rank: 2,
        value: aspect,
        disabled: locked,
        options: Object.values(SCREEN_ASPECTS).map((value) => ({ value, label: value })),
        onChange: (next) => {
          const shape = next as ScreenAspect;
          resize(widthForDiagonal(screenDiagonal(tv.width, ratio, sizeUnit), screenHeightPerWidth(shape), sizeUnit), {
            screenAspect: shape === SCREEN_ASPECTS.R16_9 ? undefined : shape,
          });
        },
      },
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
        shown: kind ? undefined : t(SCREEN_KIND_LABEL[autoKind]),
        disabled: locked,
        options: [
          { value: AUTO, label: t("roomMap:inspector.screenKindAuto", { kind: t(SCREEN_KIND_LABEL[autoKind]) }) },
          ...Object.values(SCREEN_KINDS).map((k) => ({ value: k, label: t(SCREEN_KIND_LABEL[k]) })),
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
        options: styles.map((value) => ({ value, label: t(SCREEN_STYLE_LABEL[value]) })),
        // The kind's own is stored as nothing, so a room put back as it was reads as one never touched.
        onChange: (next) => update({ screenStyle: next === styles[0] ? undefined : (next as ScreenStyle) }),
      },
      ...positionFields(t, tv, locked, (to) => update(to)),
    ],
    verbs: [deleteVerb(t, () => actions.onDelete(TV_ANCHOR_OBJECT_ID), locked)],
    moreVerbs: lock.verbs,
  });
}
