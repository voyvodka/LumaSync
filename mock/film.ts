/** The film the mock's Ambilight follows: one maths for what the lamps show and for what is drawn under the overlay. */

import { PICTURES } from "../src/features/light-area/model/pictures";
import type { TestScene } from "../src/shared/contracts/onScreen";

type Rgb = readonly [number, number, number];

const byte = (value: number) => Math.round(255 * Math.min(Math.max(value, 0), 1));

function hsv(h: number, s: number, v: number): Rgb {
  const part = (n: number) => {
    const k = (n + (((h % 1) + 1) % 1) * 6) % 6;
    return byte(v - v * s * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return [part(5), part(3), part(1)];
}

/** A night by the sea with a sun that goes round: no two edges have one colour, and all of them move. */
export function filmColour(x: number, y: number, seconds: number): Rgb {
  const sun = Math.hypot(x - 0.5 - 0.45 * Math.cos(seconds * 0.5), y - 0.5 - 0.4 * Math.sin(seconds * 0.5));
  const near = Math.exp(-sun * sun * 9);
  return hsv(0.58 + 0.2 * Math.sin(x * 3 + seconds * 0.3) - 0.5 * near, 0.85, 0.28 + 0.2 * y + 0.7 * near);
}

const COLS = 64;
const ROWS = 36;

/** Under the page of a window that is clear, or the test scene that is on the screen. */
export function playFilm(sceneOnScreen: () => TestScene | null): void {
  const canvas = document.createElement("canvas");
  canvas.width = COLS;
  canvas.height = ROWS;
  canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;z-index:-1";
  document.body.prepend(canvas);
  const context = canvas.getContext("2d");
  if (!context) return;
  const draw = () => {
    const scene = sceneOnScreen();
    if (scene) {
      PICTURES[scene](context, COLS, ROWS, performance.now());
      requestAnimationFrame(draw);
      return;
    }
    const image = context.createImageData(COLS, ROWS);
    const seconds = performance.now() / 1000;
    for (let at = 0; at < COLS * ROWS; at += 1) {
      const colour = filmColour(((at % COLS) + 0.5) / COLS, (Math.floor(at / COLS) + 0.5) / ROWS, seconds);
      image.data.set([...colour, 255], at * 4);
    }
    context.putImageData(image, 0, 0);
    requestAnimationFrame(draw);
  };
  draw();
}
