import { useLayoutEffect, useMemo, useRef } from "react";

import type { LightLook } from "@/shared/contracts/lightAreas";

import { lightOf, veilOf } from "../model/areaLight";
import styles from "./AreaVeil.module.css";

/** Fine enough that the smoothing between two of them shows no step, on a whole screen too. */
const COLS = 96;
const ROWS = 54;

/** Black over the picture, but for the part a light takes its colour from: each place as dark as it counts little. */
export function AreaVeil({ looks, aspect }: { looks: readonly LightLook[]; aspect: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const veil = useMemo(() => veilOf(lightOf(looks, aspect, COLS, ROWS)), [looks, aspect]);
  useLayoutEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const image = context.createImageData(COLS, ROWS);
    veil.forEach((dark, at) => {
      image.data[at * 4 + 3] = Math.round(dark * 255);
    });
    context.putImageData(image, 0, 0);
  }, [veil]);
  return <canvas ref={canvas} className={styles.veil} width={COLS} height={ROWS} aria-hidden />;
}
