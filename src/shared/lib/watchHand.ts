/** Says when a pointer goes down anywhere in the window and when it is let go. One let go where the page never saw it,
 *  over another window or as this one lost the focus, is found by the next move with no button down, or by that loss. */
export function watchHand(on: { down: () => void; up: () => void }): () => void {
  let isDown = false;
  const press = () => {
    isDown = true;
    on.down();
  };
  const release = () => {
    isDown = false;
    on.up();
  };
  const move = (event: PointerEvent) => {
    if (isDown && event.buttons === 0) release();
  };
  const leave = () => {
    if (isDown) release();
  };
  window.addEventListener("pointerdown", press, true);
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", release, true);
  window.addEventListener("pointercancel", release, true);
  window.addEventListener("blur", leave);
  return () => {
    window.removeEventListener("pointerdown", press, true);
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", release, true);
    window.removeEventListener("pointercancel", release, true);
    window.removeEventListener("blur", leave);
  };
}
