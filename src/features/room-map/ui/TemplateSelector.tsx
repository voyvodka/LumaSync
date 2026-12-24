import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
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
            return (
              <button
                key={tmpl.id}
                type="button"
                aria-label={t(tmpl.nameKey)}
                className={styles.card}
                onClick={() => onSelect(config)}
              >
                <span className={styles.preview}>
                  <RoomPreview config={config} />
                </span>
                <span className={styles.name}>{t(tmpl.nameKey)}</span>
                <span className={styles.facts}>{templateFacts(config, t, i18n?.language)}</span>
                <span className={styles.desc}>{t(tmpl.descKey)}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
