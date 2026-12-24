import { useTranslation } from "react-i18next";

import { shortPortName } from "@/features/device/model/deviceRail";
import type { TranslationKey } from "@/features/i18n/catalogue";
import { screenKindOf } from "@/features/room-view/model/furnitureModel";
import { placementStrip } from "@/features/strips/model/placementStrip";
import { fitStripLength, MAX_STRIP_CORNERS, resolveStripCorners, resolveStripDensity, resolveStripMountHeight, type ScreenKind, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { IconLed } from "@/shared/ui/icons";

import { backlightOf, nearScreen } from "../../model/backlight";
import { usbStripObjectId } from "../../model/objectId";
import { backlightShape } from "../../model/planBacklight";
import { addStripCorner } from "../../model/stripCorners";
import { stripFitOffer } from "../../model/stripFit";
import { defaultStripHeight, stickStripToWall } from "../../model/stripWall";
import { TYPE_DOT_COLOR } from "../../model/zoneColor";
import type { CardRender, Field, Main, Verb } from "../dock/card";
import { deleteVerb, duplicateVerb, lockParts, positionFields } from "../dock/cardFields";
import { IconMark } from "../dock/CardParts";
import type { CardSource } from "../dock/DockCard";
import { StripThumb } from "./StripThumb";

const BEHIND = {
  tv: "roomMap:inspector.usbBehind.tv",
  monitor: "roomMap:inspector.usbBehind.monitor",
} as const satisfies Record<ScreenKind, TranslationKey>;

/** An LED strip: how high it runs, its LEDs, and what is left to do with it — onto its wall first,
 *  then its connection. Behind the screen it is LED Setup's: its shape and count are shown, and set there. */
export function UsbStripCard({ strip, source, children }: { strip: UsbStripPlacement; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { config, savedStrips, stripStatus, actions } = source;
  const id = usbStripObjectId(strip.stripId);
  const locked = !!strip.locked;
  const { status, port } = stripStatus(strip);
  const online = status === "connected";
  // Behind the screen a strip is drawn as its backlight, at the screen and by no height of its own.
  const { tvAnchor: tv } = config;
  const lighting = backlightOf(config)?.strip.stripId;
  const backlight = lighting === strip.stripId;
  const shape = backlight ? backlightShape(config, savedStrips)?.shape : undefined;
  const saved = placementStrip(strip, savedStrips);
  const stuck = locked || backlight ? null : stickStripToWall(strip, config);
  const fitTo = stripFitOffer(strip, config);
  const bends = resolveStripCorners(strip).length;
  const update = (patch: Partial<UsbStripPlacement>, held?: boolean) => actions.onUpdateUsbStrip(strip.stripId, patch, held);
  const lock = lockParts(t, locked, () => actions.onToggleLock(id));
  const manage = actions.onManageUsb && { label: online ? t("roomMap:inspector.usbManage") : t("roomMap:inspector.usbConnect"), onPress: actions.onManageUsb };
  const { onOpenLedSetup } = actions;
  const setup = backlight && saved && onOpenLedSetup ? { label: t("roomMap:inspector.usbLedSetup"), accent: !shape, onPress: () => onOpenLedSetup(saved.id) } : undefined;
  const main: Main | undefined =
    lock.main ??
    setup ??
    (stuck
      ? { label: t("roomMap:inspector.usbStickToWall"), accent: true, onPress: () => update(stuck) }
      : manage && { ...manage, accent: !online });
  const height = resolveStripMountHeight(strip);
  const density = resolveStripDensity(strip);
  const densityField: Field = {
    key: "density",
    label: t("roomMap:inspector.usbDensityLabel"),
    hint: t(shape ? "roomMap:inspector.usbDensityBehindHint" : "roomMap:inspector.usbDensityHint"),
    kind: "number",
    span: 2,
    rank: 2,
    decimals: 0,
    step: 1,
    min: 1,
    max: 300,
    optional: true,
    value: density,
    placeholder: "–",
    disabled: locked,
    onCommit: (ledsPerMeter, held) => update({ ledsPerMeter: ledsPerMeter ?? null }, held),
  };
  // Which strip lights the screen is the screen's to say, so a locked one keeps its own.
  const light = (backlightStripId: string | null) => actions.onUpdateTvAnchor({ backlightStripId });
  const lightVerbs: Verb[] =
    !tv || tv.locked || locked
      ? []
      : backlight
        ? [{ key: "notBehind", label: t("roomMap:inspector.usbNotBehind"), onPress: () => light(null) }]
        : lighting === undefined && nearScreen(strip, tv)
          ? [{ key: "behind", label: t("roomMap:inspector.usbPutBehind"), onPress: () => light(strip.stripId) }]
          : [];
  const duplicate = duplicateVerb(t, () => actions.onDuplicate(id));
  const remove = deleteVerb(t, () => actions.onDelete(id), locked);

  if (shape && tv) {
    const leds = shape.leds.length;
    const how = status === "unknown" ? null : online ? port && shortPortName(port) : t("roomMap:inspector.usbConnectionDisconnected");
    const place = t(BEHIND[screenKindOf(config)]);
    return children({
      id,
      mark: <StripThumb shape={shape} tv={tv} />,
      wideMark: true,
      name: density
        ? t("roomMap:inspector.usbLedsLength", { count: leds, metres: (leds / density).toFixed(2) })
        : t("roomMap:inspector.usbLeds", { count: leds }),
      status: { text: [place, how].filter(Boolean).join(" · "), short: place, ...(status === "unknown" ? {} : { tone: online ? "live" : "idle" }), title: port ?? undefined },
      roomy: true,
      main,
      quick: [],
      more: [densityField],
      verbs: [duplicate, remove],
      moreVerbs: [...lightVerbs, ...(locked && setup ? [{ key: "setup", ...setup }] : []), ...(manage ? [{ key: "manage", ...manage }] : []), ...lock.verbs],
    });
  }

  return children({
    id,
    mark: (
      <IconMark colour={TYPE_DOT_COLOR.usb}>
        <IconLed />
      </IconMark>
    ),
    name: t("roomMap:objectPanel.ledLabel", { count: String(strip.ledCount) }),
    status:
      status === "unknown"
        ? null
        : online
          ? {
              text: [t("roomMap:inspector.usbConnectedFallback"), port && shortPortName(port)].filter(Boolean).join(" · "),
              short: t("roomMap:inspector.usbConnectedFallback"),
              tone: "live",
              title: port ?? undefined,
            }
          : {
              text: status === "unlinked" ? t("roomMap:inspector.usbNoPort") : t("roomMap:inspector.usbConnectionDisconnected"),
              tone: "idle",
              title: port ?? undefined,
            },
    main,
    quick: [
      ...(!backlight
        ? ([
            {
              key: "height",
              label: t("roomMap:inspector.heightLabel"),
              hint: t("roomMap:inspector.usbHeightHint"),
              kind: "height",
              span: 4,
              narrow: 3,
              wide: 5,
              rank: 1,
              value: height ?? defaultStripHeight(config, strip),
              min: 0,
              max: config.dimensions.heightMeters,
              fallback: { inUse: height === undefined, onRestore: (held) => update({ mountHeightMeters: null }, held) },
              disabled: locked,
              onChange: (mountHeightMeters, { held }) => update({ mountHeightMeters }, held),
            },
          ] satisfies Field[])
        : []),
      {
        key: "leds",
        label: t("roomMap:inspector.usbLedCountLabel"),
        hint: t("roomMap:inspector.usbHint"),
        kind: "number",
        span: 2,
        rank: 1,
        decimals: 0,
        step: 1,
        min: 1,
        max: 1000,
        value: strip.ledCount,
        disabled: locked,
        onCommit: (ledCount, held) => ledCount !== undefined && update({ ledCount }, held),
      },
      densityField,
    ],
    // By its start point; the end keeps its offset.
    more: positionFields(t, { x: strip.startX, y: strip.startY }, locked, (to, held) => actions.onMoveObject(id, to.x ?? strip.startX, to.y ?? strip.startY, held)),
    verbs: [duplicate, remove],
    moreVerbs: [
      ...(fitTo === undefined ? [] : [{ key: "fit", label: t("roomMap:inspector.usbFitLength", { metres: fitTo.toFixed(2) }), onPress: () => update(fitStripLength(strip)) }]),
      ...(locked || backlight || bends >= MAX_STRIP_CORNERS
        ? []
        : [
            {
              key: "corner",
              label: t("roomMap:inspector.usbAddCorner"),
              title: t("roomMap:inspector.usbCornerHint"),
              onPress: () => {
                const bent = addStripCorner(strip);
                if (bent) update({ corners: bent.corners });
              },
            },
          ]),
      ...(locked || bends === 0 ? [] : [{ key: "straighten", label: t("roomMap:inspector.usbStraighten"), onPress: () => update({ corners: null }) }]),
      ...lightVerbs,
      ...((stuck || locked || setup) && manage ? [{ key: "manage", ...manage }] : []),
      ...lock.verbs,
    ],
  });
}
