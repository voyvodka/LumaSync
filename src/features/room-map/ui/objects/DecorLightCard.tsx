import { useTranslation } from "react-i18next";

import { DECOR_LIGHT_FIXTURES, type DecorLightFixture, type LightStructure } from "@/shared/contracts/roomMap";

import { DECOR_LOWEST_M, decorLightHeight, decorLightNames } from "../../model/decorLight";
import { hangHeight } from "../../model/hueHang";
import { decorLightObjectId } from "../../model/objectId";
import { useHeldEdit } from "../../state/useHeldEdit";
import type { CardRender } from "../dock/card";
import { deleteVerb, driveMain, lockParts, positionFields } from "../dock/cardFields";
import { IconMark } from "../dock/CardParts";
import type { CardSource } from "../dock/DockCard";
import { FAMILY_KEY } from "../view/viewLightLabel";
import { DecorGlyph } from "./DecorGlyph";
import { ModelGrid, modelGridWidth } from "./ModelGrid";
import { lampPicture } from "./pictures";

/** One of the house's own lights, which LumaSync does not drive until a Hue light takes its place. */
export function DecorLightCard({ light, source, children }: { light: LightStructure; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { config, channels, actions } = source;
  const id = decorLightObjectId(light.id);
  const locked = !!light.locked;
  const { widthMeters, depthMeters, heightMeters } = config.dimensions;
  const stored = decorLightHeight(light, heightMeters);
  const hangsAt = hangHeight(light.fixture, heightMeters);
  const save = (metres: number | undefined) => actions.onDecorLightHeightChange(light.id, metres);
  const hang = () => save(undefined);
  const drag = useHeldEdit<{ height: number }>({
    stored: light,
    preview: (next) => actions.onPreviewLightRise(id, next && next.height - stored),
    same: (held) => Math.abs(held.height - stored) < 1e-9,
    commit: ({ height }) => (height === hangsAt ? hang() : save(height)),
  });
  const height = drag.held?.height ?? stored;
  const hung = hangsAt !== null && Math.abs(hangsAt - height) <= 0.005;
  const looks = Object.values(DECOR_LIGHT_FIXTURES).map((value) => ({ value, name: t(FAMILY_KEY[value]), picture: lampPicture(value) }));
  const lock = lockParts(t, locked, () => actions.onToggleLock(id));

  return children({
    id,
    mark: (
      <IconMark>
        <DecorGlyph />
      </IconMark>
    ),
    name: decorLightNames(config, t).get(light.id) ?? light.id,
    onRename: locked ? undefined : (label) => actions.onRename(id, label),
    status: { text: t("roomMap:inspector.decorNotDriven"), short: t("roomMap:inspector.typeDecor") },
    mainHint: locked ? undefined : t("roomMap:inspector.decorDriveInfo"),
    main: lock.main ?? driveMain(t, channels, source.names, (channelIndex) => actions.onDriveDecorWithHue(light.id, channelIndex)),
    stick: {
      key: "height",
      label: t("roomMap:inspector.heightLabel"),
      kind: "height",
      value: height,
      min: DECOR_LOWEST_M,
      max: heightMeters,
      disabled: locked,
      stop:
        hangsAt === null
          ? undefined
          : {
              label: hung ? t("roomMap:inspector.hueHung") : t("roomMap:inspector.hueHangShort"),
              title: hung ? t("roomMap:inspector.hueHung") : t("roomMap:inspector.hueHang"),
              at: hangsAt,
              on: hung,
              onPress: hang,
            },
      onChange: (metres, { stop, held, typed }) => {
        if (typed || !drag.hold({ height: metres })) actions.onDecorLightHeightChange(light.id, stop ? undefined : metres, held);
      },
      onRelease: drag.release,
      onCancel: drag.cancel,
    },
    quick: [
      {
        key: "model",
        label: t("roomMap:inspector.modelLabel"),
        kind: "pick",
        span: 3,
        rank: 1,
        value: light.fixture,
        disabled: locked,
        options: looks.map(({ value, name }) => ({ value, label: name })),
        panel: (pick) => <ModelGrid models={looks} picked={light.fixture} onPick={(next) => pick(next ?? light.fixture)} />,
        panelWidth: modelGridWidth(looks.length),
        onChange: (fixture) => actions.onUpdateDecorLight(light.id, { fixture: fixture as DecorLightFixture }),
      },
    ],
    more: positionFields(t, light, locked, (to, held) => actions.onMoveObject(id, to.x ?? light.x, to.y ?? light.y, held), { bounds: { x: widthMeters, y: depthMeters } }),
    verbs: [deleteVerb(t, () => actions.onDelete(id), locked)],
    moreVerbs: lock.verbs,
  });
}
