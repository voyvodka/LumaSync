import { useTranslation } from "react-i18next";

import { shortPortName } from "@/features/device/model/deviceRail";
import { fitStripLength, MAX_STRIP_CORNERS, resolveStripCorners, resolveStripDensity, resolveStripMountHeight, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { IconLed } from "@/shared/ui/icons";

import { isBacklightStrip } from "../../model/backlight";
import { usbStripObjectId } from "../../model/objectId";
import { addStripCorner } from "../../model/stripCorners";
import { stripFitOffer } from "../../model/stripFit";
import { defaultStripHeight, stickStripToWall } from "../../model/stripWall";
import { TYPE_DOT_COLOR } from "../../model/zoneColor";
import type { CardRender, Field, Main } from "../dock/card";
import { deleteVerb, duplicateVerb, lockParts, positionFields } from "../dock/cardFields";
import { IconMark } from "../dock/CardParts";
import type { CardSource } from "../dock/DockCard";

/** An LED strip: how high it runs, its LEDs, and what is left to do with it — onto its wall first,
 *  then its connection. */
export function UsbStripCard({ strip, source, children }: { strip: UsbStripPlacement; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { config, stripStatus, modelChoices, actions } = source;
  const id = usbStripObjectId(strip.stripId);
  const locked = !!strip.locked;
  const { status, port } = stripStatus(strip);
  const online = status === "connected";
  // Behind the screen a strip is drawn as its backlight, at the screen and by no height of its own.
  const backlight = isBacklightStrip(strip, config);
  const stuck = locked || backlight ? null : stickStripToWall(strip, config);
  const fitTo = stripFitOffer(strip, config);
  const bends = resolveStripCorners(strip).length;
  const update = (patch: Partial<UsbStripPlacement>, held?: boolean) => actions.onUpdateUsbStrip(strip.stripId, patch, held);
  const lock = lockParts(t, locked, () => actions.onToggleLock(id));
  const manage = actions.onManageUsb && { label: online ? t("roomMap:inspector.usbManage") : t("roomMap:inspector.usbConnect"), onPress: actions.onManageUsb };
  const main: Main | undefined =
    lock.main ??
    (stuck
      ? { label: t("roomMap:inspector.usbStickToWall"), accent: true, onPress: () => update(stuck) }
      : manage && { ...manage, accent: !online });
  const height = resolveStripMountHeight(strip);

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
      ...(modelChoices && !backlight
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
      {
        key: "density",
        label: t("roomMap:inspector.usbDensityLabel"),
        hint: t("roomMap:inspector.usbDensityHint"),
        kind: "number",
        span: 2,
        rank: 2,
        decimals: 0,
        step: 1,
        min: 1,
        max: 300,
        optional: true,
        value: resolveStripDensity(strip),
        placeholder: "–",
        disabled: locked,
        onCommit: (ledsPerMeter, held) => update({ ledsPerMeter: ledsPerMeter ?? null }, held),
      },
    ],
    // By its start point; the end keeps its offset.
    more: positionFields(t, { x: strip.startX, y: strip.startY }, locked, (to) => actions.onMoveObject(id, to.x ?? strip.startX, to.y ?? strip.startY)),
    verbs: [duplicateVerb(t, () => actions.onDuplicate(id)), deleteVerb(t, () => actions.onDelete(id), locked)],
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
      ...((stuck || locked) && manage ? [{ key: "manage", ...manage }] : []),
      ...lock.verbs,
    ],
  });
}
