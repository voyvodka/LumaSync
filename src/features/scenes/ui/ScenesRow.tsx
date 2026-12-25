import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useArrivals } from "@/shared/lib/useArrivals";
import { useFlip } from "@/shared/lib/useFlip";
import { useRadioGroup } from "@/shared/lib/useRadioGroup";
import { useSideScroll } from "@/shared/lib/useSideScroll";

import type { SceneChipData } from "../state/useScenePlayer";
import { SceneChip } from "./SceneChip";
import styles from "./ScenesRow.module.css";

interface ScenesRowProps {
  scenes: readonly SceneChipData[];
  disabled?: boolean;
  onPick: (id: string) => void;
  /** Controls at the row's end: save, the library. */
  trailing?: ReactNode;
  /** Shown in the list's place while it is empty. */
  placeholder?: ReactNode;
}

/** The user's scenes as a row of chips under the mode strip; one press is the whole look. */
export function ScenesRow({ scenes, disabled = false, onPick, trailing, placeholder }: ScenesRowProps) {
  const { t } = useTranslation();
  // A pick lands with a small scale-in; the one already chosen when the page opens does not.
  const [picked, setPicked] = useState<string | null>(null);
  const pick = (id: string) => {
    setPicked(id);
    onPick(id);
  };
  const ids = scenes.map((scene) => scene.id);
  // A chip just saved or added grows in.
  const { arrived, settled } = useArrivals(ids);
  // Reordered in the library behind the popover: the chips slide to their new places.
  const listRef = useRef<HTMLDivElement | null>(null);
  useFlip(listRef, ids);
  const activeId = scenes.find((scene) => scene.active)?.id;
  // One tab stop and the arrow keys, as the mode strip above: six chips were six tab stops.
  const { itemProps } = useRadioGroup({
    values: ids,
    value: activeId ?? null,
    onChange: pick,
    isDisabled: (id) => disabled || scenes.find((scene) => scene.id === id)?.unavailable === true,
  });
  // Names too: a renamed chip changes width, and the edges' fades are measured afresh.
  const more = useSideScroll(
    listRef,
    scenes.map((scene) => `${scene.id}:${scene.name}`).join("\n"),
    activeId ? `[data-flip-id="${activeId}"]` : undefined,
  );
  return (
    <div className={styles.row}>
      {scenes.length === 0 && placeholder ? (
        <div className={styles.list}>{placeholder}</div>
      ) : (
        <div
          ref={listRef}
          className={styles.list}
          role="radiogroup"
          aria-label={t("lights:scenes.title")}
          data-more={more}
        >
          {scenes.map((scene) => (
            <SceneChip
              key={scene.id}
              scene={scene}
              item={itemProps(scene.id)}
              disabled={disabled}
              data-arrived={arrived.has(scene.id) || undefined}
              data-picked={picked === scene.id || undefined}
              data-flip-id={scene.id}
              onAnimationEnd={(event) => {
                if (event.target === event.currentTarget) settled(scene.id);
              }}
            />
          ))}
        </div>
      )}
      {trailing ? <div className={styles.trailing}>{trailing}</div> : null}
    </div>
  );
}
