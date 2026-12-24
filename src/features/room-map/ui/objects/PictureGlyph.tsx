import { hexCss, toneCss } from "@/features/room-view/model/furnitureModel";
import type { FurnitureTone } from "@/shared/contracts/roomMap";

const PAPER = hexCss(0xefe9de);
const ART = [hexCss(0x3f679a), hexCss(0xb8892f), hexCss(0xb4513e)];

/** The pictures from the front, as the 3D room hangs them: from above they are a line on the wall. */
export function PictureGlyph({ tone = "walnut", height = 36 }: { tone?: FurnitureTone; height?: number }) {
  return (
    <svg viewBox="0 0 48 36" width={(height * 48) / 36} height={height} fill={PAPER} stroke={toneCss(tone)} strokeWidth="1.5" aria-hidden="true">
      <path d="M1.5 1.5h23v33h-23zM29.5 1.5h17v16.5h-17zM29.5 22.5h17v12h-17z" />
      <g stroke="none">
        <path d="M6 14h14v16H6z" fill={ART[0]} />
        <path d="M33 8h10v6H33z" fill={ART[1]} />
        <path d="M33 26.5h10v4H33z" fill={ART[2]} />
      </g>
    </svg>
  );
}
