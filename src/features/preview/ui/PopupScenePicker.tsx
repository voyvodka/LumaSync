import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { SCENE_KINDS, type SceneKind } from "@/shared/contracts/preview";

import styles from "./PopupScenePicker.module.css";

// Literal keys, not a template: the orphan ratchet reads source text.
const SCENE_NAMES = {
  edgeTour: "preview:scenes.names.edgeTour",
  spiral: "preview:scenes.names.spiral",
  sunset: "preview:scenes.names.sunset",
  colorFields: "preview:scenes.names.colorFields",
  letterbox: "preview:scenes.names.letterbox",
  latency: "preview:scenes.names.latency",
} as const satisfies Record<SceneKind, TranslationKey>;

interface PopupScenePickerProps {
  /** The scene that plays, `null` with none. */
  playing: SceneKind | null;
  /** A start or stop is in flight: a press is ignored until it lands, but nothing dims. */
  busy: boolean;
  /** False while the session is still being read, or closed with the window put away. */
  ready?: boolean;
  onPick: (kind: SceneKind) => void;
}

/** The test scenes, first in the popup. A press plays one; the playing one's press stops it. */
export function PopupScenePicker({ playing, busy, ready = true, onPick }: PopupScenePickerProps) {
  const { t } = useTranslation();
  // A scene that starts lands its stop mark; one already playing when the popup shows does not.
  const [seen, setSeen] = useState({ playing, ready, landed: false });
  if (playing !== seen.playing || ready !== seen.ready) {
    setSeen({ playing, ready, landed: playing === seen.playing ? seen.landed : ready && seen.ready });
  }
  return (
    <div className={styles.grid} role="group" aria-label={t("preview:scenes.label")}>
      {SCENE_KINDS.map((kind) => {
        const name = t(SCENE_NAMES[kind]);
        const isPlaying = playing === kind;
        return (
          <button
            key={kind}
            type="button"
            className={styles.tile}
            aria-pressed={isPlaying}
            data-landed={(isPlaying && seen.landed) || undefined}
            title={isPlaying ? t("preview:scenes.stop", { name }) : undefined}
            onClick={() => {
              if (!busy) onPick(kind);
            }}
            data-testid={`popup-scene-${kind}`}
          >
            <span className={styles.swatch} data-scene={kind} aria-hidden="true" />
            <span className={styles.name}>{name}</span>
          </button>
        );
      })}
    </div>
  );
}
