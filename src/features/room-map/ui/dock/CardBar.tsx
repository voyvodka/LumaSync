import { useTranslation } from "react-i18next";

import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { IconClose } from "@/shared/ui/icons";

import type { Card } from "./card";
import styles from "./CardParts.module.css";
import { Cell, Identity, LeadButton, MainButton, VerbIcon } from "./CardParts";
import { MoreMenu } from "./MoreMenu";
import { fieldWidth, useFitting } from "./useFitting";

const ICON_AND_GAP = 40;

/** The selection in one row: who it is, its values by name, one button for what to do next, and the
 *  rest under "More". Edges fall on one grid whatever the card, so nothing jumps from one to the next. */
export function CardBar({ card, onClose }: { card: Card; onClose: () => void }) {
  const { t } = useTranslation();
  const { ref, size, shown, rest, free } = useFitting(card.quick, card.lead ? ICON_AND_GAP : 0);
  return (
    <div className={styles.bar} data-testid="dock-card">
      <Identity card={card} />
      <div ref={ref} className={styles.fields}>
        {shown.map((field) => (
          <Cell key={field.key} field={field} width={fieldWidth(field, size)} />
        ))}
        {card.lead && <LeadButton verb={card.lead} free={free} />}
      </div>
      <div className={styles.tail}>
        {card.main && !card.main.last && <MainButton main={card.main} />}
        {card.verbs.map((verb) => (
          <VerbIcon key={verb.key} verb={verb} />
        ))}
        {card.main?.last && <MainButton main={card.main} />}
        <MoreMenu card={card} extra={rest} />
        <IconButton className={styles.icon} label={t("roomMap:dock.close")} icon={<IconClose />} onClick={onClose} />
      </div>
    </div>
  );
}
