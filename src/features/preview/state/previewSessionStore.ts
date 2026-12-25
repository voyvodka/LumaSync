import { useEffect } from "react";

import type { PreviewSession, SceneKind } from "@/shared/contracts/preview";
import { createStore, useStoreSelector } from "@/shared/lib/store";

import { previewOpenFailure, type PreviewOpenFailure } from "../previewOpenFailure";
import { listenPreviewOpenFailed } from "../previewEventsApi";
import { usePreviewSession } from "./usePreviewSession";

/** The main window's copy of the session, for the switch and the card; Rust owns it. */
const store = createStore<PreviewSession>({ state: "closed" });

/** An answer that came ahead of its event. */
export function adoptPreviewSession(session: PreviewSession): void {
  store.set(session);
}

export function usePreviewOn(): boolean {
  return useStoreSelector(store, (session) => session.state !== "closed");
}

const pictureOf = (session: PreviewSession) => (session.state === "scene" ? session.scene : null);

/** The picture the lights show now, in place of the mode; `null` with none. */
export function usePlayingPicture(): SceneKind | null {
  return useStoreSelector(store, pictureOf);
}

/** A picture has the lights or is about to, read as it is now. */
export function pictureTakesLights(): boolean {
  const session = store.get();
  return session.state === "scene" || (session.state === "live" && session.sceneStarting);
}

/** Follows the session for the whole window. Mounted once, by the shell. */
export function useFollowPreviewSession(onOpenFailed: (failure: PreviewOpenFailure) => void): void {
  const session = usePreviewSession();
  useEffect(() => {
    if (session !== null) store.set(session);
  }, [session]);

  // `onOpenFailed` has to be stable, or a press between two listeners would be missed.
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    void listenPreviewOpenFailed((result) => {
      const failure = previewOpenFailure(result);
      if (alive && failure !== null) onOpenFailed(failure);
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch((error: unknown) => {
        console.error("[LumaSync] preview open-failed listener failed:", error);
      });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [onOpenFailed]);
}
