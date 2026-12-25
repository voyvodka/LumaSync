import { useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";
import { IconPlus } from "@/shared/ui/icons";
import { BLANK_TEMPLATE_ID } from "../model/roomNames";
import { ROOM_TEMPLATES } from "../model/roomTemplates";
import { templateFacts } from "../model/templateFacts";
import { RoomPreview } from "./RoomPreview";
import styles from "./TemplateSelector.module.css";

interface TemplateSelectorProps {
  onSelect: (config: RoomMapConfig) => void;
  /** Takes the keys, for when what held them went as the cards came. */
  focusOnMount?: boolean;
}

export function TemplateSelector({ onSelect, focusOnMount = false }: TemplateSelectorProps) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const gridRef = useRef<HTMLDivElement | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as it mounts.
  useEffect(() => {
    if (focusOnMount) gridRef.current?.querySelector("button")?.focus();
  }, []);

  return (
    <div className={styles.page} data-room-page="">
      <div className={styles.column}>
        <h3 className={styles.title}>{t("roomMap:templates.title")}</h3>
        <p className={styles.subtitle}>{t("roomMap:templates.subtitle")}</p>
        <div ref={gridRef} className={styles.grid}>
          {ROOM_TEMPLATES.map((tmpl) => {
            const config = tmpl.config();
            const [facts, desc] = [`${id}-${tmpl.id}-facts`, `${id}-${tmpl.id}-desc`];
            const pick = { type: "button", "aria-label": t(tmpl.nameKey), onClick: () => onSelect(config) } as const;
            if (tmpl.id === BLANK_TEMPLATE_ID) {
              return (
                <button key={tmpl.id} {...pick} className={cx(styles.card, styles.blank)} aria-describedby={desc}>
                  <IconPlus />
                  <span className={styles.name}>{t(tmpl.nameKey)}</span>
                  <span id={desc} className={styles.facts}>
                    {t(tmpl.descKey)}
                  </span>
                </button>
              );
            }
            return (
              <button key={tmpl.id} {...pick} className={styles.card} title={t(tmpl.descKey)} aria-describedby={`${facts} ${desc}`}>
                <span className={styles.preview}>
                  <RoomPreview config={config} />
                </span>
                <span className={styles.name}>{t(tmpl.nameKey)}</span>
                <span id={facts} className={styles.facts}>
                  {templateFacts(config, t, i18n?.language)}
                </span>
                <span id={desc} hidden>
                  {t(tmpl.descKey)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
