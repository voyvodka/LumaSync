// What a light of each brand is, for the page of brands. Ours, never a maker's mark, colour or product picture:
// docs/architecture/design-language.md, "A brand is its name and our drawing".

import type { ReactNode } from "react";

import { LIGHT_BRAND, type LightBrand, type LightBrandInfo } from "@/shared/contracts/lights";

import { infoOf, type BrandTile } from "../model/brandCatalogue";
import { BridgeDrawing, CableDrawing, StripDrawing } from "./drawings";

const drawing = (children: ReactNode) => (
  <svg viewBox="0 0 64 40" width="64" height="40" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

const BY_FORM: Record<LightBrandInfo["form"], ReactNode> = {
  strip: <StripDrawing />,
  bars: drawing(
    <>
      <rect x="19" y="8" width="26" height="17" rx="2" />
      <path d="M32 25v6M27 31h10M6 32h6.5M51.5 32H58" />
      <rect x="7" y="7" width="4.5" height="22" rx="2.25" />
      <rect x="52.5" y="7" width="4.5" height="22" rx="2.25" />
    </>,
  ),
  bulb: drawing(<path d="M27 25.5a10.5 10.5 0 1 1 10 0V29H27zM28.5 33h7M30 36.5h4" />),
  panels: drawing(<path d="M23 4l7.5 4.3V17L23 21.3 15.5 17V8.3zM39 4l7.5 4.3V17L39 21.3 31.5 17V8.3zM31 18.7l7.5 4.3v8.7L31 36l-7.5-4.3V23z" />),
  box: drawing(
    <>
      <rect x="8" y="12" width="22" height="16" rx="3" />
      <rect x="36" y="15.5" width="22" height="9" rx="1.5" />
      <path d="M14.5 20h.01M20 20h5M30 20h6" />
      <path strokeWidth="3" d="M41 20h.01M47 20h.01M53 20h.01" />
    </>,
  ),
  keyboard: drawing(
    <>
      <rect x="7" y="11" width="37" height="18" rx="3" />
      <path strokeWidth="2.4" d="M13 17h.01M19 17h.01M25 17h.01M31 17h.01M37 17h.01" />
      <path d="M16 23.5h19M53.5 15.5V18" />
      <rect x="49" y="12" width="9" height="16" rx="4.5" />
    </>,
  ),
  board: drawing(
    <>
      <rect x="16" y="4" width="32" height="32" rx="3" />
      <rect x="22" y="11" width="11" height="11" rx="1.5" />
      <path d="M40 10v13M43 10v13M22 29h20" />
    </>,
  ),
};

/** Lights along the edge of a screen. */
const ROUND_A_SCREEN = drawing(
  <>
    <rect x="16" y="7" width="32" height="20" rx="2" />
    <path d="M32 27v6M25.5 33h13" />
    <path strokeWidth="3" d="M11 11h.01M11 17h.01M11 23h.01M53 11h.01M53 17h.01M53 23h.01M18 2.5h.01M25 2.5h.01M32 2.5h.01M39 2.5h.01M46 2.5h.01" />
  </>,
);

const OWN: Partial<Record<LightBrand, ReactNode>> = {
  [LIGHT_BRAND.HUE]: <BridgeDrawing />,
  skydimo: ROUND_A_SCREEN,
  beelight: ROUND_A_SCREEN,
  nanoleaf_usb: ROUND_A_SCREEN,
  openrgb: BY_FORM.keyboard,
  yeelight: drawing(<path d="M25 5h14l5 14H20zM32 19v14M25 35h14" />),
  twinkly: drawing(
    <>
      <path d="M4 9c14 9 42 9 56 0M12 13v5M22 15.3v5M32 16v5M42 15.3v5M52 13v5" />
      <circle cx="12" cy="21" r="3" />
      <circle cx="22" cy="23.3" r="3" />
      <circle cx="32" cy="24" r="3" />
      <circle cx="42" cy="23.3" r="3" />
      <circle cx="52" cy="21" r="3" />
    </>,
  ),
  ddp: drawing(
    <>
      <rect x="21" y="9" width="22" height="22" rx="3" />
      <path d="M21 15h-5M21 20h-5M21 25h-5M43 15h5M43 20h5M43 25h5M27.5 20.5a6.4 6.4 0 0 1 9 0M29.8 23.2a3.2 3.2 0 0 1 4.4 0" />
    </>,
  ),
};

export function BrandDrawing({ tile }: { tile: BrandTile }) {
  if (tile === "usb") return <CableDrawing />;
  return OWN[tile] ?? BY_FORM[infoOf(tile).form];
}
