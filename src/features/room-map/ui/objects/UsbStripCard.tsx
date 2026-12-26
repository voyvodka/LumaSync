import { useTranslation } from "react-i18next";

import { shortPortName } from "@/features/device/model/deviceRail";
import type { TranslationKey } from "@/features/i18n/catalogue";
import { screenKindOf } from "@/features/room-view/model/furnitureModel";
import { metresText } from "@/features/calibration/model/tapeEntry";
import { isWholeStrip, placementStrip, placementTape } from "@/features/strips/model/placementStrip";
import { MAX_STRIP_CORNERS, resolveStripCorners, resolveStripDensity, resolveStripMountHeight, resolveStripRises, type ScreenKind, stripPath, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { formatNumber } from "@/shared/lib/formatNumber";
import { IconLed } from "@/shared/ui/icons";

import { backlightOf, nearScreen } from "../../model/backlight";
import { usbStripObjectId } from "../../model/objectId";
import { backlightShape } from "../../model/backlightShape";
import { type AroundKind, stripAround } from "../../model/stripAround";
import { addStripCorner, continueStrip, isShapedStrip, longestLeg, removeStripCorner } from "../../model/stripCorners";
import { fitInRoom, stripFitOffer } from "../../model/stripFit";
import { ceilingOf, stepPoint, straightened, stripPlacePatch, stripShapePatch, stripStartHeight, stripStartRange, stripTapeGap, withPointHeight } from "../../model/stripPath";
import { stickStripToWall } from "../../model/stripWall";
import { keptLength, stripCoil, unwound, wound } from "../../model/stripWrap";
import { stripWordOf } from "../../state/useUsbStripStatus";
import { TYPE_DOT_COLOR } from "../../model/zoneColor";
import type { CardRender, Field, Main, MenuVerb } from "../dock/card";
import { deleteVerb, duplicateVerb, lockParts, positionFields } from "../dock/cardFields";
import { IconMark } from "../dock/CardParts";
import type { CardSource } from "../dock/DockCard";
import { IconAddCorner, IconAround, IconBehind, IconFit, IconLeave, IconNotBehind, IconRemoveCorner, IconSetup, IconStraighten, IconToWall, IconUnwind, IconWind } from "../dock/menuIcons";
import { poleFields } from "./poleFields";
import { StripThumb } from "./StripThumb";

const BEHIND = {
  tv: "roomMap:inspector.usbBehind.tv",
  monitor: "roomMap:inspector.usbBehind.monitor",
} as const satisfies Record<ScreenKind, TranslationKey>;

const AROUND = {
  door: "roomMap:inspector.usbAround.door",
  desk: "roomMap:inspector.usbAround.desk",
  shelf: "roomMap:inspector.usbAround.shelf",
} as const satisfies Record<AroundKind, TranslationKey>;

/** What winding a strip on or off changes, for a patch. */
const wrapPatch = ({ startX, startY, endX, endY, mountHeightMeters, corners, rises, wrap }: UsbStripPlacement): Partial<UsbStripPlacement> => ({
  startX,
  startY,
  endX,
  endY,
  corners,
  rises,
  wrap,
  ...(mountHeightMeters !== undefined && { mountHeightMeters }),
});

/** An LED strip: how high it runs, or the point of it that is picked, its LEDs, and what is left to
 *  do with it — round the door, round a pole, along the desk or in front of the shelf it lies at, or onto its wall; then its connection, its next corner once it is bent. Behind the screen it is LED Setup's: its shape and count are shown, and set there. */
export function UsbStripCard({ strip, source, children }: { strip: UsbStripPlacement; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { config, savedStrips, stripStatus, actions, stripPoint = null, flat = false } = source;
  const id = usbStripObjectId(strip.stripId);
  const locked = !!strip.locked;
  const now = stripStatus(strip);
  const { status, port, off } = now;
  const word = stripWordOf(now);
  const online = status === "connected";
  // Behind the screen a strip is drawn as its backlight, at the screen and by no height of its own.
  const { tvAnchor: tv } = config;
  const lighting = backlightOf(config)?.strip.stripId;
  const backlight = lighting === strip.stripId;
  const shape = backlight ? backlightShape(config, savedStrips)?.shape : undefined;
  const saved = placementStrip(strip, savedStrips);
  // One that is a whole saved strip has its LEDs and its length in LED Setup: they are said here, and set there.
  const linked = isWholeStrip(strip, config.usbStrips, savedStrips);
  const tape = placementTape(strip, config.usbStrips, savedStrips);
  const count = tape?.leds ?? strip.ledCount;
  /** What it is called, where a light is drawn by it; its LEDs then stand under it. */
  const lit = source.names.lightOf(strip);
  const dark = tape && tape.spare > 0 ? t(tape.second ? "calibration:setup.dark" : "roomMap:inspector.usbSpare", { count: tape.spare }) : null;
  const spare = [backlight && tape?.second && t("calibration:setup.laps"), backlight && tape?.zigzag && t("calibration:setup.rows", { count: tape.zigzag.lines }), dark].filter(Boolean).join(" · ") || null;
  const stuck = locked || backlight ? null : stickStripToWall(strip, config);
  const near = locked || backlight ? null : stripAround(strip, config);
  const around = near && { label: t(AROUND[near.kind]), onPress: () => update(stripPlacePatch(near.strip)) };
  // Where the wall's own offer would be. One shaped by hand is shaped on by its main button, and one that lies at
  // its wall is first connected: the offer waits under "More" for both. One laid round another piece and carried
  // here is asked round this one.
  const aroundFirst = around && (isShapedStrip(strip) ? near.fromOther : stuck || online);
  const fitTo = stripFitOffer(strip, config);
  const bends = resolveStripCorners(strip).length;
  const update = (patch: Partial<UsbStripPlacement>, held?: boolean) => actions.onUpdateUsbStrip(strip.stripId, patch, held);
  const lock = lockParts(t, locked, () => actions.onToggleLock(id));
  // One that is off is not asked to connect: its page has its switch.
  const manage = actions.onManageUsb && { label: online || off ? t("roomMap:inspector.usbManage") : t("roomMap:inspector.usbConnect"), onPress: actions.onManageUsb };
  const { onOpenLedSetup } = actions;
  const openSetup = saved && !saved.isBrand && onOpenLedSetup && (() => onOpenLedSetup(saved.id));
  const setup = backlight && openSetup ? { label: t("roomMap:inspector.usbLedSetup"), accent: !shape, onPress: openSetup } : undefined;
  const raised = resolveStripRises(strip) !== null;
  const point = stripPoint === null ? undefined : stripPath(strip)[stripPoint];
  // From the point picked, else in the middle of the longest run.
  const addCorner = () => {
    const leg = longestLeg(strip);
    const bent = addStripCorner(strip, leg);
    const next = stripPoint === null ? bent && { strip: bent, point: leg + 1 } : continueStrip(strip, stripPoint, config);
    if (!next) return;
    const { endX, endY } = next.strip;
    update({ ...stripShapePatch(next.strip), ...((endX !== strip.endX || endY !== strip.endY) && { endX, endY }) });
    actions.onPickStripPoint(strip.stripId, next.point, bends + 2);
  };
  const coil = backlight ? null : stripCoil(config, strip);
  const corner =
    locked || backlight || coil || bends >= MAX_STRIP_CORNERS
      ? undefined
      : { label: t("roomMap:inspector.usbAddCorner"), title: t(flat ? "roomMap:inspector.usbCornerFlatHint" : "roomMap:inspector.usbCornerHint"), onPress: addCorner };
  // One being shaped takes its next corner; a straight one is asked onto its wall, then to connect.
  const shaping = corner && isShapedStrip(strip) ? corner : undefined;
  const main: Main | undefined =
    lock.main ??
    setup ??
    (aroundFirst
      ? { ...around, accent: true }
      : stuck
        ? { label: t("roomMap:inspector.usbStickToWall"), accent: true, onPress: () => update(stripPlacePatch(stuck)) }
        : (shaping ?? (manage && { ...manage, accent: !online && !off })));
  const density = tape?.ledsPerMeter ?? resolveStripDensity(strip);
  const ledsField: Field = {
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
  };
  const densityField: Field = {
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
    value: density,
    placeholder: "–",
    disabled: locked,
    onCommit: (ledsPerMeter, held) => update(ledsPerMeter === undefined ? { ledsPerMeter: null, ...keptLength(strip) } : { ledsPerMeter }, held),
  };
  // Which strip lights the screen is the screen's to say, so a locked one keeps its own.
  const light = (backlightStripId: string | null) => actions.onUpdateTvAnchor({ backlightStripId });
  const heightField = (): Field => {
    const shared = { kind: "height", span: 4, narrow: 3, wide: 5, rank: 1, disabled: locked } as const;
    if (stripPoint !== null && point) {
      return {
        ...shared,
        // Its own field: a number half typed for one point is not the next one's.
        key: `height-${stripPoint}`,
        label: t(
          stripPoint === 0
            ? "roomMap:inspector.usbStartHeightLabel"
            : stripPoint > bends
              ? "roomMap:inspector.usbEndHeightLabel"
              : "roomMap:inspector.usbCornerHeightLabel",
        ),
        hint: t("roomMap:inspector.usbPointHeightHint"),
        value: Math.min(stripStartHeight(config, strip) + point.z, ceilingOf(config)),
        min: 0,
        max: config.dimensions.heightMeters,
        onChange: (height, { held }) => {
          const { mountHeightMeters, rises } = withPointHeight(config, strip, stripPoint, height);
          update({ mountHeightMeters, rises }, held);
        },
      };
    }
    const unset = resolveStripMountHeight(strip) === undefined;
    return {
      ...shared,
      key: "height",
      label: t("roomMap:inspector.heightLabel"),
      hint: t("roomMap:inspector.usbHeightHint"),
      value: stripStartHeight(config, strip),
      ...stripStartRange(config, strip),
      // With points of its own height the strip has no height to go back to: the default is where it lies.
      ...(!raised && { fallback: { inUse: unset, onRestore: (held) => update({ mountHeightMeters: null }, held) } }),
      onChange: (mountHeightMeters, { held }) => update({ mountHeightMeters }, held),
    };
  };
  const lightVerbs: MenuVerb[] =
    !tv || tv.locked || locked
      ? []
      : backlight
        ? [{ key: "notBehind", icon: <IconNotBehind />, label: t("roomMap:inspector.usbNotBehind"), onPress: () => light(null) }]
        : lighting === undefined && !coil && nearScreen(strip, tv)
          ? [{ key: "behind", icon: <IconBehind />, label: t("roomMap:inspector.usbPutBehind"), onPress: () => light(strip.stripId) }]
          : [];
  const away = (key: string, icon: MenuVerb["icon"], to: Pick<MenuVerb, "label" | "onPress">): MenuVerb => ({ key, icon, group: "away", label: to.label, onPress: to.onPress });
  const duplicate = duplicateVerb(t, () => actions.onDuplicate(id));
  const remove = deleteVerb(t, () => actions.onDelete(id), locked);

  if (shape && tv) {
    const how = word === null ? null : now.away ? t(word) : port && shortPortName(port);
    const place = t(BEHIND[screenKindOf(config)]);
    const leds = density ? t("roomMap:inspector.usbLedsLength", { count, metres: metresText(count / density) }) : t("roomMap:inspector.usbLeds", { count });
    return children({
      id,
      mark: <StripThumb shape={shape} tv={tv} />,
      wideMark: true,
      name: lit ?? leds,
      status: {
        text: [lit && leds, place, spare, how].filter(Boolean).join(" · "),
        short: [lit && t("roomMap:inspector.usbLeds", { count }), place, spare].filter(Boolean).join(" · "),
        ...(status === "unknown" ? {} : { tone: now.away ? "idle" : "live" }),
        title: [dark && t("roomMap:inspector.usbSparePlace"), port].filter(Boolean).join(" · ") || undefined,
      },
      roomy: true,
      main,
      quick: [],
      more: [],
      verbs: [duplicate, remove],
      moreVerbs: [...lightVerbs, ...(locked && setup ? [away("setup", <IconSetup />, setup)] : []), ...(manage ? [away("manage", <IconLeave />, manage)] : []), ...lock.verbs],
    });
  }

  const gap = coil ? (coil.over > 0.01 ? { run: coil.taped, missing: -coil.over } : undefined) : backlight ? undefined : stripTapeGap(config, strip);
  const connection = word === null ? null : { text: t(word), tone: now.away ? ("idle" as const) : ("live" as const) };
  // The bar holds how much is missing or over; "More" says the whole of it.
  const metres = gap && formatNumber(Math.abs(gap.missing), 2);
  const fit = gap && t(gap.missing > 0 ? "roomMap:inspector.usbTapeShort" : "roomMap:inspector.usbTapeOver", { metres });
  const note = gap && t(gap.missing > 0 ? "roomMap:inspector.usbTapeShortNote" : "roomMap:inspector.usbTapeOverNote", { run: formatNumber(gap.run, 2), metres });
  const measured = density !== undefined && !backlight;
  const long = measured ? t("roomMap:inspector.usbLedsLength", { count, metres: metresText(count / density) }) : null;
  const leds = lit && (long ?? t("roomMap:inspector.usbLeds", { count }));

  return children({
    id,
    mark: (
      <IconMark colour={TYPE_DOT_COLOR.usb}>
        <IconLed />
      </IconMark>
    ),
    name: lit ?? long ?? t("roomMap:objectPanel.ledLabel", { count: String(count) }),
    ...(measured && !lit && { shortName: t("roomMap:inspector.usbLeds", { count }) }),
    status: fit
      ? { text: fit, warn: gap.missing > 0, title: [note, leds, connection?.text, port].filter(Boolean).join(" · ") }
      : connection && {
          ...connection,
          ...(!now.away && { text: [connection.text, leds, spare, port && shortPortName(port)].filter(Boolean).join(" · "), short: connection.text }),
          title: port ?? undefined,
        },
    note,
    main,
    quick: [
      ...(coil ? poleFields(t, strip, coil, locked, update) : backlight ? [] : [heightField()]),
      ...(linked ? [] : [ledsField, densityField]),
    ],
    // The picked point's own place, else the whole strip by its start.
    more: positionFields(t, point ?? { x: strip.startX, y: strip.startY }, locked, (to, held) => {
      if (stripPoint === null || !point) return actions.onMoveObject(id, to.x ?? strip.startX, to.y ?? strip.startY, held);
      const moved = stepPoint(strip, stripPoint, (to.x ?? point.x) - point.x, (to.y ?? point.y) - point.y, config);
      const place = stripPoint === 0 ? { startX: moved.startX, startY: moved.startY } : stripPoint > bends ? { endX: moved.endX, endY: moved.endY } : { corners: moved.corners };
      // Kept as high as it was: written once where it lies would have changed it.
      const { mountHeightMeters, rises } = moved;
      update({ ...place, ...(mountHeightMeters !== strip.mountHeightMeters && { mountHeightMeters, ...(rises !== undefined && { rises }) }) }, held);
    }),
    verbs: [...(linked && openSetup && !setup ? [{ key: "setup", icon: <IconSetup />, label: t("roomMap:inspector.usbLedSetup"), onPress: openSetup }] : []), duplicate, remove],
    moreVerbs: [
      ...(around && !aroundFirst ? [{ key: "around", icon: <IconAround />, ...around }] : []),
      ...(stuck && aroundFirst ? [{ key: "wall", icon: <IconToWall />, label: t("roomMap:inspector.usbStickToWall"), onPress: () => update(stripPlacePatch(stuck)) }] : []),
      ...(fitTo === undefined ? [] : [{ key: "fit", icon: <IconFit />, label: t("roomMap:inspector.usbFitLength", { metres: formatNumber(fitTo, 2) }), onPress: () => update(stripPlacePatch(fitInRoom(strip, config))) }]),
      ...(locked || backlight
        ? []
        : coil
          ? [{ key: "unwind", icon: <IconUnwind />, label: t("roomMap:inspector.usbUnwind"), onPress: () => update(wrapPatch(unwound(config, strip))) }]
          : [{ key: "wind", icon: <IconWind />, label: t("roomMap:inspector.usbWind"), title: t("roomMap:inspector.usbWindHint"), onPress: () => update(wrapPatch(wound(config, strip))) }]),
      ...(corner && corner !== main ? [{ key: "corner", icon: <IconAddCorner />, ...corner }] : []),
      ...(locked || stripPoint === null || stripPoint === 0 || stripPoint > bends
        ? []
        : [{ key: "removeCorner", icon: <IconRemoveCorner />, label: t("roomMap:inspector.usbRemoveCorner"), onPress: () => update(stripShapePatch(removeStripCorner(strip, stripPoint - 1))) }]),
      ...(locked || bends === 0 ? [] : [{ key: "straighten", icon: <IconStraighten />, label: t("roomMap:inspector.usbStraighten"), onPress: () => update(stripShapePatch(straightened(strip))) }]),
      ...lightVerbs,
      ...((aroundFirst || stuck || locked || setup || corner === main) && manage ? [away("manage", <IconLeave />, manage)] : []),
      ...lock.verbs,
    ],
  });
}
