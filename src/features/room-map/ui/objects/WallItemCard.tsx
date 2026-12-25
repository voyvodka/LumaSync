import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { CURTAIN_STYLES, CURTAIN_TONES, type CurtainStyle, PICTURE_TONES, type PictureStructure, type WindowStructure } from "@/shared/contracts/roomMap";
import { formatNumber } from "@/shared/lib/formatNumber";

import { pictureObjectId, windowObjectId } from "../../model/objectId";
import { pictureBottom, picturesUpTo, type WallItem, wallItemNames } from "../../model/wallItems";
import { useDragStart } from "../../state/useDragStart";
import type { CardRender, Field } from "../dock/card";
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

/** A window or a picture. */
export function WallItemCard({ item, source, children }: { item: WallItem; source: CardSource; children: CardRender }) {
  return item.kind === "window" ? <WindowCard item={item} source={source}>{children}</WindowCard> : <PictureCard item={item} source={source}>{children}</PictureCard>;
}

/** A window's curtains: all of it there is to change, since the window came with the room's template. */
function WindowCard({ item, source, children }: { item: WindowStructure; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { config, actions } = source;
  return children({
    id: windowObjectId(item.id),
    mark: (
      <IconMark>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
          <path d="M2.5 2.5h11v11h-11zM8 2.5v11" />
        </svg>
      </IconMark>
    ),
    name: wallItemNames(config, t).get(item.id) ?? item.id,
    status: { text: `${formatNumber(item.width, 2)} × ${formatNumber(item.heightMeters, 2)} m` },
    quick: [
      {
        key: "curtains",
        label: t("roomMap:wallItem.curtains"),
        kind: "pick",
        span: 3,
        rank: 1,
        value: item.curtains ?? NONE,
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
              rank: 1 as const,
              node: <TonePicker value={item.curtainTone} tones={CURTAIN_TONES} onChange={(curtainTone) => actions.onUpdateWallItem(item, { curtainTone })} />,
            },
          ]
        : []),
    ],
    more: [],
    verbs: [],
    moreVerbs: [],
  });
}

const LEAST_M = 0.2;
const WIDEST_M = 3;
const mm = (v: number) => Math.round(v * 1000) / 1000;

/** A picture's height on its wall, its frames' colour and its size. */
function PictureCard({ item, source, children }: { item: PictureStructure; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { config, actions } = source;
  const id = pictureObjectId(item.id);
  const locked = !!item.locked;
  const lock = lockParts(t, locked, () => actions.onToggleLock(id));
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
    min: LEAST_M,
    max,
    value: item[key],
    disabled: locked,
    onScrubEnd: drag.end,
    onCommit: (next, held) => next !== undefined && onCommit(next, held),
  });
  return children({
    id,
    mark: <PictureGlyph tone={item.tone} height={18} />,
    name: wallItemNames(config, t).get(item.id) ?? item.id,
    onRename: locked ? undefined : (label) => actions.onRename(id, label),
    status: { text: `${formatNumber(item.width, 2)} × ${formatNumber(item.heightMeters, 2)} m` },
    main: lock.main,
    quick: [
      {
        key: "height",
        label: t("roomMap:inspector.heightLabel"),
        hint: t("roomMap:wallItem.pictureHeightHint"),
        kind: "height",
        span: 4,
        narrow: 3,
        wide: 5,
        rank: 1,
        value: item.bottomMeters + half,
        min: half,
        max: Math.max(top - half, half),
        disabled: locked,
        onChange: (next, { held }) => actions.onUpdateWallItem(item, { bottomMeters: pictureBottom(item, next, roomHeight) }, held),
      },
      {
        key: "tone",
        label: t("roomMap:inspector.toneLabel"),
        kind: "node",
        span: 1,
        rank: 1,
        node: <TonePicker value={item.tone} tones={PICTURE_TONES} disabled={locked} onChange={(tone) => actions.onUpdateWallItem(item, { tone })} />,
      },
      size("width", t("roomMap:inspector.widthLabel"), WIDEST_M, (width, held) => actions.onUpdateWallItem(item, { width }, held)),
      // About its middle, where the height is read.
      size("heightMeters", t("roomMap:wallItem.pictureTall"), top, (heightMeters, held) => {
        const from = drag.from(held);
        const middle = from.bottomMeters + from.heightMeters / 2;
        actions.onUpdateWallItem(item, { heightMeters, bottomMeters: mm(pictureBottom({ heightMeters }, middle, roomHeight)) }, held);
      }),
    ],
    more: [],
    verbs: [duplicateVerb(t, () => actions.onDuplicate(id)), deleteVerb(t, () => actions.onDelete(id), locked)],
    moreVerbs: lock.verbs,
  });
}
