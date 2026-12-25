import type { TranslationKey } from "@/features/i18n/catalogue";
import type { SceneKind } from "@/shared/contracts/preview";
import { cx } from "@/shared/lib/cx";

import styles from "./PictureSwatch.module.css";

// Literal keys, not a template: the orphan ratchet reads source text.
export const PICTURE_NAMES = {
  edgeTour: "preview:pictures.names.edgeTour",
  spiral: "preview:pictures.names.spiral",
  sunset: "preview:pictures.names.sunset",
  colorFields: "preview:pictures.names.colorFields",
  letterbox: "preview:pictures.names.letterbox",
  latency: "preview:pictures.names.latency",
} as const satisfies Record<SceneKind, TranslationKey>;

export function PictureSwatch({ kind, className }: { kind: SceneKind; className?: string }) {
  return <span className={cx(styles.swatch, className)} data-scene={kind} aria-hidden="true" />;
}
