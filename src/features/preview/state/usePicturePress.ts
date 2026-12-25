import { useRef, useState } from "react";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { PREVIEW_STATUS, type PreviewSessionStatusCode, type SceneKind } from "@/shared/contracts/preview";

import { startPreviewScene, stopPreviewScene } from "../previewApi";

/** What a start or stop that did not happen says. */
const FAILURES: Partial<Record<PreviewSessionStatusCode, TranslationKey>> = {
  [PREVIEW_STATUS.SCENE_NO_OUTPUT]: "preview:status.PREVIEW_SCENE_NO_OUTPUT",
  [PREVIEW_STATUS.SCENE_CAPTURE_DENIED]: "preview:status.PREVIEW_SCENE_CAPTURE_DENIED",
  [PREVIEW_STATUS.SCENE_START_FAILED]: "preview:status.PREVIEW_SCENE_START_FAILED",
  [PREVIEW_STATUS.SCENE_TEST_PATTERN_ACTIVE]: "preview:status.PREVIEW_SCENE_TEST_PATTERN_ACTIVE",
  [PREVIEW_STATUS.DISPLAY_NOT_FOUND]: "preview:status.PREVIEW_DISPLAY_NOT_FOUND",
  [PREVIEW_STATUS.RESTORE_FAILED]: "preview:status.PREVIEW_RESTORE_FAILED",
};

export interface PicturePress {
  /** What the last press asked for, until it is answered; `null` in it is the user's own screen. */
  pending: { picture: SceneKind | null } | null;
  failure: TranslationKey | null;
  press: (picture: SceneKind | null) => void;
}

/**
 * Plays a picture, or stops it. Every press goes out at once and the last one wins, in Rust as
 * here: an answer to an earlier one says nothing any more.
 */
export function usePicturePress(): PicturePress {
  const [pending, setPending] = useState<PicturePress["pending"]>(null);
  const [failure, setFailure] = useState<TranslationKey | null>(null);
  const last = useRef(0);

  const press = (picture: SceneKind | null) => {
    const mine = ++last.current;
    setFailure(null);
    setPending({ picture });
    void (picture === null ? stopPreviewScene() : startPreviewScene(picture)).then((result) => {
      if (mine !== last.current) return;
      setPending(null);
      const said = FAILURES[result.status.code];
      if (said === undefined) return;
      setFailure(said);
      console.warn(`[LumaSync] picture ${picture ?? "stop"}: ${result.status.code}`, result.status.details ?? "");
    });
  };

  return { pending, failure, press };
}
