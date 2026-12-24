import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { CURTAIN_STYLES, CURTAIN_TONES, type CurtainStyle } from "@/shared/contracts/roomMap";

import { windowObjectId } from "../../model/objectId";
import { type WallItem, wallItemNames } from "../../model/wallItems";
import type { CardRender } from "../dock/card";
import { IconMark } from "../dock/CardParts";
import type { CardSource } from "../dock/DockCard";
import { TonePicker } from "../dock/DockSwatches";

const NONE = "none";

const CURTAIN_LABEL = {
  open: "roomMap:wallItem.curtain.open",
  closed: "roomMap:wallItem.curtain.closed",
} as const satisfies Record<CurtainStyle, TranslationKey>;

/** A window's curtains: all of it there is to change, since the window came with the room's template. */
export function WallItemCard({ item, source, children }: { item: WallItem; source: CardSource; children: CardRender }) {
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
    status: { text: `${item.width.toFixed(2)} × ${item.heightMeters.toFixed(2)} m` },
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
