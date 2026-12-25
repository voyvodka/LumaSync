import type { ButtonHTMLAttributes, Ref } from "react";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";
import type { RadioItemProps } from "@/shared/lib/useRadioGroup";

import type { SceneChipData } from "../state/useScenePlayer";
import styles from "./SceneChip.module.css";

interface SceneChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, keyof RadioItemProps> {
  scene: SceneChipData;
  item: RadioItemProps & { ref: Ref<HTMLButtonElement> };
}

/** One scene, its colour and its name; one press is the whole look. */
export function SceneChip({ scene, item, disabled, className, ...rest }: SceneChipProps) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      {...rest}
      {...item}
      aria-checked={scene.active}
      className={cx(styles.chip, className)}
      disabled={disabled || scene.unavailable}
      title={scene.unavailable ? t("lights:scenes.unavailable") : scene.name}
      data-testid={`scene-${scene.id}`}
    >
      <SceneFace scene={scene} />
    </button>
  );
}

/** What a scene looks like, wherever it is listed. */
export function SceneFace({ scene }: { scene: Pick<SceneChipData, "name" | "swatch"> }) {
  return (
    <>
      <span className={styles.swatch} style={{ background: scene.swatch }} aria-hidden />
      <span className={styles.name}>{scene.name}</span>
    </>
  );
}
