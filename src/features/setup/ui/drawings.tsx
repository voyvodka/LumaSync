// The list's own drawings. What a light is, never whose: no maker's mark stands here.

import type { ReactNode } from "react";

import { LIGHT_BRAND, type LightBrand, type LightBrandInfo, type LightPartKind } from "@/shared/contracts/lights";

import { infoOf } from "../model/brandCatalogue";
import { isUnnamedUsb, type FoundRow } from "../model/foundRows";

const mark = (children: ReactNode) => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

const USB = mark(
  <>
    <path d="M5.6 6.4V2.2h4.8v4.2" />
    <rect x="4" y="6.4" width="8" height="5.6" rx="1.4" />
    <path d="M8 12v2" />
  </>,
);
const BULB = mark(
  <>
    <path d="M5.9 10.4a4.1 4.1 0 1 1 4.2 0v1.1H5.9z" />
    <path d="M6.6 13.7h2.8" />
  </>,
);
const WIFI = mark(
  <>
    <path d="M1.8 6.6a8.8 8.8 0 0 1 12.4 0M4.2 9a5.4 5.4 0 0 1 7.6 0" />
    <circle cx="8" cy="11.8" r=".9" fill="currentColor" stroke="none" />
  </>,
);

const STRIP = mark(
  <>
    <path d="M1.4 10.6c2.6-4.6 5-4.4 6.6-2.2s4 2.4 6.6-2.4" />
    <path strokeWidth="2.7" d="M3.2 8.4h.01M6.4 7h.01M9.6 9.4h.01M12.8 8.4h.01" />
  </>,
);
const PANELS = mark(<path d="M5.3 1.9l3 1.75v3.5L5.3 8.9l-3-1.75v-3.5zM10.7 7.1l3 1.75v3.5l-3 1.75-3-1.75v-3.5z" />);
const KEYBOARD = mark(
  <>
    <rect x="1.5" y="4.3" width="13" height="7.6" rx="1.5" />
    <path d="M4.3 6.9h.01M6.8 6.9h.01M9.3 6.9h.01M11.8 6.9h.01M5.3 9.4h5.4" />
  </>,
);
const BOARD = mark(
  <>
    <rect x="2.5" y="2.5" width="11" height="11" rx="1.4" />
    <rect x="5.3" y="5" width="4" height="4" rx=".6" />
    <path d="M11.4 5v4M5.3 11.3h5" />
  </>,
);
const BOX = mark(
  <>
    <rect x="1.5" y="5" width="7" height="6" rx="1.3" />
    <path d="M8.5 8h6" />
    <path strokeWidth="2.7" d="M11 8h.01M14 8h.01" />
  </>,
);

const FORM_MARK: Record<LightBrandInfo["form"], ReactNode> = {
  strip: STRIP,
  bars: STRIP,
  bulb: BULB,
  panels: PANELS,
  box: BOX,
  keyboard: KEYBOARD,
  board: BOARD,
};

/** `other`: whatever hangs on a header or a hub, most often LEDs in a row. */
const PART_MARK: Record<LightPartKind | "other", ReactNode> = {
  other: STRIP,
  keyboard: KEYBOARD,
  mouse: mark(
    <>
      <rect x="4.6" y="2" width="6.8" height="12" rx="3.4" />
      <path d="M8 4.7v2" />
    </>,
  ),
  graphicsCard: mark(
    <>
      <rect x="1.5" y="4.5" width="13" height="7" rx="1.3" />
      <circle cx="5.6" cy="8" r="1.7" />
      <circle cx="10.6" cy="8" r="1.7" />
    </>,
  ),
  memory: mark(
    <>
      <rect x="1.5" y="5" width="13" height="5" rx=".9" />
      <path d="M4.5 10v2M7 10v2M9.5 10v2M12 10v2M4.5 7.5h2M9 7.5h2.5" />
    </>,
  ),
  motherboard: BOARD,
};

const OWN_MARK: Partial<Record<LightBrand, ReactNode>> = {
  openrgb: KEYBOARD,
  twinkly: mark(
    <>
      <path d="M1.4 4c4 3.2 9.2 3.2 13.2 0M4 5.7v2.4M8 6.5v2.4M12 5.7v2.4" />
      <circle cx="4" cy="9.7" r="1.5" />
      <circle cx="8" cy="10.5" r="1.5" />
      <circle cx="12" cy="9.7" r="1.5" />
    </>,
  ),
};

export function UsbMark() {
  return USB;
}

export function BulbMark() {
  return BULB;
}

export function RowMark({ row }: { row: FoundRow }) {
  if (row.kind === "bridge") return BULB;
  if (isUnnamedUsb(row.found)) return USB;
  return <BrandMark brand={row.found.brands[0] ?? LIGHT_BRAND.WLED} part={row.found.part === null ? null : (row.found.partKind ?? "other")} />;
}

/** `part`: what one of several lights on a device is, which says more than whose it is. */
export function BrandMark({ brand, part = null }: { brand: LightBrand; part?: LightPartKind | "other" | null }) {
  if (part !== null) return PART_MARK[part];
  return brand === LIGHT_BRAND.WLED ? WIFI : (OWN_MARK[brand] ?? FORM_MARK[infoOf(brand).form]);
}

/** A plug on its cable and the port it goes into. */
export function CableDrawing() {
  return (
    <svg viewBox="0 0 64 40" width="64" height="40" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 20h8" />
      <rect x="10" y="12" width="18" height="16" rx="3" />
      <path d="M28 16h9v8h-9M46 20h4M54 10v20" />
    </svg>
  );
}

/** Points of light along a cord. */
export function StripDrawing() {
  return (
    <svg viewBox="0 0 64 40" width="64" height="40" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M4 26c8-14 16-14 24-6s16 12 32-6" />
      <path strokeWidth="4.4" d="M10 18.6h.01M19 14.8h.01M28 20h.01M38 25.4h.01M49 23.6h.01M58 16.4h.01" />
    </svg>
  );
}

/** The square bridge from above: its three small lights and the round button. */
export function BridgeDrawing({ size = 40 }: { size?: number }) {
  return (
    <svg viewBox="0 0 80 80" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={size > 60 ? 1.6 : 3} strokeLinecap="round" aria-hidden="true">
      <rect x="4" y="4" width="72" height="72" rx="16" />
      <circle cx="40" cy="44" r="19" />
      <path strokeWidth={size > 60 ? 3 : 5} d="M29 15h.01M40 15h.01M51 15h.01" />
    </svg>
  );
}
