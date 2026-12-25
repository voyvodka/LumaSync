/** A window from the front, as the 3D room draws it: from above it is a line in the wall. */
export function WindowGlyph() {
  return (
    <svg viewBox="0 0 40 36" width={40} height={36} fill="none" stroke="var(--lm-ink)" strokeWidth="1.75" aria-hidden="true">
      <path d="M4 3h32v27H4z" fill="color-mix(in srgb, var(--lm-zone-1) 45%, transparent)" />
      <path d="M20 3v27M1.5 32h37" />
    </svg>
  );
}
