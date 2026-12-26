// PictureApp — root of the `on-screen-picture` window: the app's own picture, full screen under what is set on the
// screen, for Ambilight to follow. Black until the session's lights are there, which is once the capture sees this
// window.

import { useEffect, useRef } from "react";

import type { OnScreenSession } from "@/shared/contracts/onScreen";

import { type PictureKind, PICTURES } from "../model/pictures";
import { useOnScreenSession } from "../state/useOnScreenSession";
import styles from "./PictureApp.module.css";

/** The capture takes no more than 30 a second, so a faster screen would only draw for itself. */
const FRAME_MS = 1000 / 30;

function pictureOf(session: OnScreenSession | null): PictureKind | null {
  if (session?.state !== "open" || session.starting) return null;
  if (session.show === "delay") return "flash";
  return session.show !== "area" || session.picture ? session.testScene : null;
}

export function PictureApp() {
  const picture = pictureOf(useOnScreenSession());
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    // CSS pixels, not device pixels: the capture samples a downscaled frame,
    // and a picture is smooth colour that gains nothing from more of them.
    let drawn: number | null = null;
    const fit = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      // Emptied by its new size.
      drawn = null;
    };
    fit();
    window.addEventListener("resize", fit);
    if (picture === null) {
      ctx.fillStyle = "rgb(0 0 0)";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return () => window.removeEventListener("resize", fit);
    }
    const render = PICTURES[picture];
    // Each starts from its own beginning.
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
  }, [picture]);

  return (
    <div className={styles.root} data-picture={picture ?? "none"}>
      <canvas ref={canvasRef} className={styles.canvas} aria-hidden="true" />
    </div>
  );
}
