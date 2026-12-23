import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { IconClose } from "@/shared/ui/icons";

import type { Card } from "./card";
import styles from "./CardParts.module.css";
import { Cell, Identity, MainButton, MoreButton, VerbIcon } from "./CardParts";
import { fieldWidth, useFitting } from "./useFitting";

/** The selection in one row: who it is, its values by name, one button for what to do next, and the
 *  rest under "More". Edges fall on one grid whatever the card, so nothing jumps from one to the next. */
export function CardBar({ card, onClose, children }: { card: Card; onClose: () => void; children?: ReactNode }) {
  const { t } = useTranslation();
  const { ref, size, shown, rest } = useFitting(card.quick);
  return (
    <div className={styles.bar} data-testid="dock-card">
      <Identity card={card} />
      <div ref={ref} className={styles.fields}>
        {shown.map((field) => (
          <Cell key={field.key} field={field} width={fieldWidth(field, size)} compact={size === "narrow"} />
        ))}
        {children}
      </div>
      <div className={styles.tail}>
        {card.main && <MainButton main={card.main} />}
        {card.verbs.map((verb) => (
          <VerbIcon key={verb.key} verb={verb} />
        ))}
        <MoreButton card={card} extra={rest} stopToo={size === "narrow"} />
        <IconButton className={styles.icon} label={t("roomMap:dock.close")} icon={<IconClose />} onClick={onClose} />
      </div>
    </div>
  );
}
