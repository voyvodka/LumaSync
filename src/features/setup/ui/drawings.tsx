// The list's own drawings. What a light is, never whose: no maker's mark stands here.

import type { ReactNode } from "react";

import { useFoundLook } from "@/features/looks/state/useLooks";
import { LookMark } from "@/features/looks/ui/LookMark";
import type { FoundLight } from "@/shared/contracts/lights";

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
export function UsbMark() {
  return USB;
}

export function BulbMark() {
  return BULB;
}

export function RowMark({ row }: { row: FoundRow }) {
  if (row.kind === "bridge") return BULB;
  if (isUnnamedUsb(row.found)) return USB;
  return <FoundLook found={row.found} />;
}

function FoundLook({ found }: { found: FoundLight }) {
  const { look } = useFoundLook(found);
  // A server of many devices, of which it says none yet, is the computer they are on.
  const isServer = found.part === null && found.brands[0] === "openrgb";
  return <LookMark look={isServer ? "pcTower" : look} />;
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
