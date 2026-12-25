// SceneApp — root of the `led-preview-scene` window: the test scene the
// session names, full screen under the twin and the bar, for Ambilight to
// capture. A press on it ends it (`sceneWayOut.ts`). Black until the session names a scene, which it does only once the
// capture can see this window.

import { useEffect, useRef } from "react";

import type { SceneKind } from "@/shared/contracts/preview";
import { SCENE_RENDERERS } from "../scenes";
import { usePreviewSession } from "../state/usePreviewSession";
import styles from "./SceneApp.module.css";

/** The capture takes no more than 30 a second, so a faster screen would only draw for itself. */
const FRAME_MS = 1000 / 30;

export function SceneApp() {
  const session = usePreviewSession();
  const scene: SceneKind | null = session?.state === "scene" ? session.scene : null;
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    // CSS pixels, not device pixels: the capture samples a downscaled frame,
    // and a scene is smooth colour that gains nothing from more of them.
    let drawn: number | null = null;
    const fit = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      // Emptied by its new size.
      drawn = null;
    };
    fit();
    window.addEventListener("resize", fit);
    if (scene === null) {
      ctx.fillStyle = "rgb(0 0 0)";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return () => window.removeEventListener("resize", fit);
    }
    const render = SCENE_RENDERERS[scene];
    // Each scene starts from its own beginning.
    const startedAt = performance.now();
    let frame = 0;
    const draw = (now: number) => {
      // Counted from the start and not from the last one, or a wake a hair early would skip a frame.
      const due = Math.floor((now - startedAt) / FRAME_MS);
      if (due !== drawn) {
        drawn = due;
        render(ctx, canvas.width, canvas.height, now - startedAt);
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", fit);
    };
  }, [scene]);

  return (
    <div className={styles.root} data-scene={scene ?? "none"}>
      <canvas ref={canvasRef} className={styles.canvas} aria-hidden="true" />
    </div>
  );
}
