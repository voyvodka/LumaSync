/** All of them, among the lamps' own drawings (`LampGlyph`). */
export function AllLightsGlyph() {
  return (
    <svg viewBox="0 0 40 36" width={40} height={36} fill="none" stroke="var(--lm-ink)" strokeWidth="1.5" aria-hidden="true">
      <g fill="color-mix(in srgb, var(--lm-amber) 55%, transparent)">
        <circle cx="13" cy="12" r="6" />
        <circle cx="27" cy="12" r="6" />
        <circle cx="20" cy="25" r="6" />
      </g>
    </svg>
  );
}
