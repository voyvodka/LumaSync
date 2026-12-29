/** A strip behind the screen of a tab, to be set up on it: 94 LEDs from the lower left corner, with a stand in the
 *  middle of the lower edge. The ones that are lit glow on the edge of the window. */
const LEDS = 94;
const STAND = 6;

const placeAt = (led: number): [number, number] => {
  const [w, h] = [window.innerWidth, window.innerHeight];
  const pitch = (2 * (w + h)) / (LEDS + STAND);
  const before = h * 2 + w * 1.5;
  let along = (led + 0.5) * pitch;
  if (along > before - (STAND * pitch) / 2) along += STAND * pitch;
  if (along < h) return [0, h - along];
  if (along < h + w) return [along - h, 0];
  if (along < 2 * h + w) return [w, along - h - w];
  return [w - (along - 2 * h - w), h];
};

let glow: HTMLElement | null = null;

export function lightStrip(from: number, to: number): void {
  glow?.remove();
  glow = null;
  if (to <= from || !new URLSearchParams(window.location.search).has("window")) return;
  glow = document.createElement("div");
  glow.id = "mock-strip-glow";
  glow.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483000";
  for (let led = from; led < Math.min(to, LEDS); led += 1) {
    const [x, y] = placeAt(led);
    const one = document.createElement("i");
    one.dataset.led = String(led);
    one.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:70px;height:70px;margin:-35px;border-radius:50%;background:radial-gradient(#fff,#ffffff55 35%,transparent 70%)`;
    glow.append(one);
  }
  document.body.append(glow);
}
