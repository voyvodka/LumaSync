import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { OWN_CURTAINS, OWN_DOOR, OWN_FRAMES } from "@/features/room-view/model/furnitureModel";
import { CURTAIN_STYLES, CURTAIN_TONES, type CurtainStyle, DOOR_TONES, type DoorStructure, PICTURE_TONES, type PictureStructure, type WindowStructure } from "@/shared/contracts/roomMap";
import { formatNumber } from "@/shared/lib/formatNumber";

import { widestMakingWay } from "../../model/makeWay";
import { LEAST_OPENING_M, type Opening, widenedOpening } from "../../model/openings";
import { PICTURE_SIDE_M, pictureBottom, picturesUpTo, type WallItem, type WallItemPatch, wallItemNames, wallItemObjectId } from "../../model/wallItems";
import { useDragStart } from "../../state/useDragStart";
import type { Card, CardRender, Field } from "../dock/card";
import { deleteVerb, duplicateVerb, lockParts } from "../dock/cardFields";
import { IconMark } from "../dock/CardParts";
import type { CardSource } from "../dock/DockCard";
import { TonePicker } from "../dock/DockSwatches";
import { PictureGlyph } from "./PictureGlyph";

const NONE = "none";

const CURTAIN_LABEL = {
  open: "roomMap:wallItem.curtain.open",
  closed: "roomMap:wallItem.curtain.closed",
} as const satisfies Record<CurtainStyle, TranslationKey>;

/** A window, a door or a picture. */
export function WallItemCard({ item, source, children }: { item: WallItem; source: CardSource; children: CardRender }) {
  if (item.kind === "window") return <WindowCard item={item} source={source}>{children}</WindowCard>;
  if (item.kind === "door") return <DoorCard item={item} source={source}>{children}</DoorCard>;
  return <PictureCard item={item} source={source}>{children}</PictureCard>;
}

const mm = (v: number) => Math.round(v * 1000) / 1000;
/** To the centimetre below: a limit rounded up was a limit passed. */
const cmUnder = (v: number) => Math.floor(v * 100 + 1e-6) / 100;

/** What every card of a thing on a wall has the same: its name, its size over it, a copy, the bin and the lock. */
function wallCard(t: TFunction, item: WallItem, { config, actions }: CardSource) {
  const id = wallItemObjectId(item);
  const locked = !!item.locked;
  const lock = lockParts(t, locked, () => actions.onToggleLock(id));
  return {
    id,
    name: wallItemNames(config, t).get(item.id) ?? item.id,
    onRename: locked ? undefined : (label: string) => actions.onRename(id, label),
    status: { text: `${formatNumber(item.width, 2)} × ${formatNumber(item.heightMeters, 2)} m` },
    main: lock.main,
    more: [],
    verbs: [duplicateVerb(t, () => actions.onDuplicate(id)), deleteVerb(t, () => actions.onDelete(id), locked)],
    moreVerbs: lock.verbs,
  } satisfies Partial<Card>;
}

/** A window's or a door's measures, each stopped by the wall it is in. */
function useMeasures(t: TFunction, item: Opening, { config, actions }: CardSource) {
  const drag = useDragStart(item);
  const tall = config.dimensions.heightMeters;
  const metres = (key: "width" | "heightMeters" | "sillMeters", label: string, value: number, min: number, max: number, patch: (next: number, held?: boolean) => WallItemPatch): Field => ({
    key,
    label,
    kind: "number",
    span: 2,
    rank: 1,
    pair: key === "sillMeters" ? undefined : "size",
    unit: "m",
    min,
    max: Math.max(cmUnder(max), min),
    value,
    disabled: !!item.locked,
    onScrubEnd: drag.end,
    onCommit: (next, held) => next !== undefined && actions.onUpdateWallItem(item, patch(next, held), held),
  });
  const off = item.kind === "window" ? item.sillMeters : 0;
  const size = [
    metres("width", t("roomMap:inspector.widthLabel"), item.width, LEAST_OPENING_M, widestMakingWay(config, item), (width, held) => widenedOpening(config, drag.from(held), width)),
    metres("heightMeters", t("roomMap:wallItem.tall"), item.heightMeters, LEAST_OPENING_M, tall - off, (heightMeters) => ({ heightMeters })),
  ];
  return { size, sill: metres("sillMeters", t("roomMap:wallItem.sill"), off, 0, tall - item.heightMeters, (sillMeters) => ({ sillMeters })) };
}

const OPENING_WAYS = [
  { value: "in-left", label: "roomMap:wallItem.openingWay.inLeft" },
  { value: "in-right", label: "roomMap:wallItem.openingWay.inRight" },
  { value: "out-left", label: "roomMap:wallItem.openingWay.outLeft" },
  { value: "out-right", label: "roomMap:wallItem.openingWay.outRight" },
] as const satisfies readonly { value: `${DoorStructure["swing"]}-${DoorStructure["hinge"]}`; label: TranslationKey }[];

/** A door's size and which way it opens. */
function DoorCard({ item, source, children }: { item: DoorStructure; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { size } = useMeasures(t, item, source);
  return children({
    ...wallCard(t, item, source),
    mark: (
      <IconMark>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
          <path d="M4 14V2h8v12M2 14h12M9.75 7.5v1.5" />
        </svg>
      </IconMark>
    ),
    quick: [
      ...size,
      {
        key: "opening",
        label: t("roomMap:wallItem.opening"),
        hint: t("roomMap:wallItem.openingHint"),
        kind: "pick",
        span: 4,
        narrow: 3,
        rank: 1,
        value: `${item.swing}-${item.hinge}`,
        disabled: !!item.locked,
        testId: "door-opening",
        options: OPENING_WAYS.map(({ value, label }) => ({ value, label: t(label) })),
        onChange: (next) => {
          const [swing, hinge] = next.split("-") as [DoorStructure["swing"], DoorStructure["hinge"]];
          source.actions.onUpdateWallItem(item, { swing, hinge });
        },
      },
      {
        key: "tone",
        label: t("roomMap:inspector.toneLabel"),
        kind: "node",
        span: 1,
        rank: 1,
        node: <TonePicker value={item.tone} tones={DOOR_TONES} own={OWN_DOOR} disabled={!!item.locked} onChange={(tone) => source.actions.onUpdateWallItem(item, { tone })} />,
      },
    ],
  });
}

/** A window's size, how high it is set, and its curtains. */
function WindowCard({ item, source, children }: { item: WindowStructure; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { actions } = source;
  const card = wallCard(t, item, source);
  const { size, sill } = useMeasures(t, item, source);
  const disabled = !!item.locked;
  return children({
    ...card,
    mark: (
      <IconMark>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
          <path d="M2.5 2.5h11v11h-11zM8 2.5v11" />
        </svg>
      </IconMark>
    ),
    quick: [
      ...size,
      sill,
      {
        key: "curtains",
        label: t("roomMap:wallItem.curtains"),
        kind: "pick",
        span: 2,
        rank: 2,
        value: item.curtains ?? NONE,
        disabled,
        testId: "window-curtains",
        options: [{ value: NONE, label: t("roomMap:wallItem.curtain.none") }, ...Object.values(CURTAIN_STYLES).map((value) => ({ value, label: t(CURTAIN_LABEL[value]) }))],
        onChange: (next) => actions.onUpdateWallItem(item, { curtains: next === NONE ? undefined : (next as CurtainStyle) }),
      },
      ...(item.curtains
        ? [
            {
              key: "tone",
              label: t("roomMap:inspector.toneLabel"),
              kind: "node" as const,
              span: 1 as const,
              rank: 2 as const,
              node: <TonePicker value={item.curtainTone} tones={CURTAIN_TONES} own={OWN_CURTAINS} disabled={disabled} onChange={(curtainTone) => actions.onUpdateWallItem(item, { curtainTone })} />,
            },
          ]
        : []),
    ],
  });
}

/** A picture's height on its wall, its frames' colour and its size. */
function PictureCard({ item, source, children }: { item: PictureStructure; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { config, actions } = source;
  const card = wallCard(t, item, source);
  const locked = !!item.locked;
  const roomHeight = config.dimensions.heightMeters;
  const top = picturesUpTo(roomHeight);
  const half = item.heightMeters / 2;
  const drag = useDragStart(item);
  const size = (key: "width" | "heightMeters", label: string, max: number, onCommit: (next: number, held?: boolean) => void): Field => ({
    key,
    label,
    kind: "number",
    span: 2,
    rank: 2,
    pair: "size",
    unit: "m",
    min: PICTURE_SIDE_M[0],
    max,
    value: item[key],
    disabled: locked,
    onScrubEnd: drag.end,
    onCommit: (next, held) => next !== undefined && onCommit(next, held),
  });
  return children({
    ...card,
    mark: <PictureGlyph tone={item.tone} height={18} />,
    stick: {
      key: "height",
      label: t("roomMap:inspector.heightLabel"),
      hint: t("roomMap:wallItem.pictureHeightHint"),
      kind: "height",
      value: item.bottomMeters + half,
      min: half,
      max: Math.max(top - half, half),
      disabled: locked,
      onChange: (next, { held }) => actions.onUpdateWallItem(item, { bottomMeters: pictureBottom(item, next, roomHeight) }, held),
    },
    quick: [
      {
        key: "tone",
        label: t("roomMap:inspector.toneLabel"),
        kind: "node",
        span: 1,
        rank: 1,
        node: <TonePicker value={item.tone} tones={PICTURE_TONES} own={OWN_FRAMES} disabled={locked} onChange={(tone) => actions.onUpdateWallItem(item, { tone })} />,
      },
      size("width", t("roomMap:inspector.widthLabel"), PICTURE_SIDE_M[1], (width, held) => actions.onUpdateWallItem(item, { width }, held)),
      // About its middle, where the height is read.
      size("heightMeters", t("roomMap:wallItem.pictureTall"), top, (heightMeters, held) => {
        const from = drag.from(held);
        const middle = from.bottomMeters + from.heightMeters / 2;
        actions.onUpdateWallItem(item, { heightMeters, bottomMeters: mm(pictureBottom({ heightMeters }, middle, roomHeight)) }, held);
      }),
    ],
  });
}
