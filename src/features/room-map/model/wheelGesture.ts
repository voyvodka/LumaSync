/** Two fingers on a trackpad pan and a pinch zooms, as every map does; a mouse wheel's notches zoom. */
export function wheelGesture(event: Pick<WheelEvent, "ctrlKey" | "deltaMode" | "deltaX" | "deltaY">): "pinch" | "notch" | "pan" {
  if (event.ctrlKey) return "pinch";
  const notch = event.deltaMode !== 0 || (event.deltaX === 0 && Math.abs(event.deltaY) >= 50 && Number.isInteger(event.deltaY));
  return notch ? "notch" : "pan";
}
