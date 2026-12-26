import { useTranslation } from "react-i18next";

import type { HueAreaMessage } from "@/features/hue/model/hueAreaMessage";
import { USUAL_LIGHT_LIMIT } from "@/features/hue/ui/HueAreaLights";
import { LIGHT_VIEW } from "@/features/lights/model/lightState";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import { RowButton, RowNote } from "@/shared/ui/SettingRow/SettingRow";

import type { HueChoice, HueSetup } from "../state/useHueSetup";
import styles from "./AddLight.module.css";
import { BulbMark } from "./drawings";
import { FoundRowItem } from "./FoundRowItem";

/** The rooms and areas of the bridge, each with one button. */
export function HueRooms({ setup }: { setup: HueSetup }) {
  const { t } = useTranslation();
  const { choices, editor, isRead, busy } = setup;
  const hasAreas = choices.some(({ kind }) => kind === "area");

  const placeOf = (choice: HueChoice): string => {
    if (choice.blocked !== null) return t(choice.blocked === "held" ? LIGHT_VIEW.usedElsewhere.word : "setup:rooms.none");
    if (choice.kind === "area") return `${t("setup:rooms.ready")} · ${t("hue:areas.lights", { count: choice.area.lightCount })}`;
    const { lightCount, serviceIds } = choice.room;
    const count =
      lightCount > serviceIds.length
        ? t("setup:rooms.some", { count: serviceIds.length, all: lightCount })
        : t("hue:areas.lights", { count: lightCount });
    return hasAreas && choice.room.roomId !== null ? `${t("setup:rooms.room")} · ${count}` : count;
  };

  if (!isRead && editor.message === null) return <RowNote tone="status">{t("hue:areaEdit.reading")}</RowNote>;
  const next = choices.find(({ blocked, isCurrent }) => blocked === null && !isCurrent)?.key;
  return (
    <>
      {/* Over the rows: under a long list it would be out of sight. */}
      {editor.message === null ? null : <AreaMessage message={editor.message} />}
      <ul className={styles.rows}>
        {choices.map((choice) => (
          <FoundRowItem
            key={choice.key}
            rowKey={choice.key}
            mark={<BulbMark />}
            name={choice.name ?? t("setup:rooms.noRoom")}
            place={choice.isCurrent ? `${t("setup:rooms.current")} · ${placeOf(choice)}` : placeOf(choice)}
            does="light"
            isNext={choice.key === next}
            isBusy={busy === choice.key}
            hasButton={choice.blocked !== "noLights"}
            isBlocked={busy !== null || choice.blocked !== null}
            problem={null}
            question={null}
            onPress={() => setup.take(choice)}
          />
        ))}
      </ul>
      {isRead && choices.length === 0 ? <RowNote tone="status">{t("hue:areaEdit.noLights")}</RowNote> : null}
      {!isRead || choices.length === 0 ? (
        <RowButton onClick={() => setup.begin(false)} data-testid="rooms-again">
          {t("device:strip.action.retry")}
        </RowButton>
      ) : null}
    </>
  );
}

export function AreaMessage({ message }: { message: HueAreaMessage }) {
  const { t } = useTranslation();
  return (
    <RowNote tone="status" testId="rooms-say">
      {t(message.text, {
        name: message.name,
        max: USUAL_LIGHT_LIMIT,
        parts: message.parts?.map((part) => t(`hue:areaEdit.parts.${part}`)).join(", "),
      })}
      {message.code && !message.isGood ? (
        <>
          {" "}
          <InfoTip label={t("hue:page.codeTip")}>
            {t("hue:card.codeLabel")} <code>{message.code}</code>
          </InfoTip>
        </>
      ) : null}
    </RowNote>
  );
}
