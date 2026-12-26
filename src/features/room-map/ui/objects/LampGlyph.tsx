import type { ReactNode } from "react";

import type { LampFamily } from "@/features/room-view/model/lampFamily";

/** What of it is lit: a face, or a line that shines. */
const LIT = { fill: "color-mix(in srgb, var(--lm-amber) 55%, transparent)" };
const BURNS = { stroke: "var(--lm-amber)", strokeWidth: 2.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** Each lamp from the front, as large as the others whatever its own size: this is to tell them apart. */
const DRAWN: Readonly<Record<LampFamily, ReactNode>> = {
  floorLamp: (
    <>
      <path d="M14 3h12l3 9H11z" {...LIT} />
      <path d="M20 12v19M13 32.5h14" />
    </>
  ),
  signe: (
    <>
      <path d="M20 3v27" {...BURNS} />
      <path d="M15 32.5h10" />
    </>
  ),
  playBar: (
    <>
      <rect x="16.5" y="8" width="7" height="22" rx="2" {...LIT} />
      <path d="M13 32.5h14" />
    </>
  ),
  wallWasher: (
    <>
      <path d="M14 31V17l12-6v20z" />
      <path d="M14 17l12-6M9 12 5 5M15 9l-2-7M21 6V1" {...BURNS} />
    </>
  ),
  tableLamp: (
    <>
      <path d="M14 6h12l3 9H11z" {...LIT} />
      <path d="M20 15c-5 5-5 13-2 17h4c3-4 3-12-2-17z" />
    </>
  ),
  glowColumn: (
    <>
      <rect x="14" y="6" width="12" height="21" rx="4" {...LIT} />
      <path d="M14 31.5h12v-4H14z" />
    </>
  ),
  go: (
    <>
      <path d="M9 24a11 11 0 0 1 22 0c0 3-4 5-11 5S9 27 9 24z" {...LIT} />
      <path d="M12 32.5h16" />
    </>
  ),
  iris: (
    <>
      <circle cx="20" cy="17" r="11" {...LIT} />
      <path d="M13 32.5h14M20 28v4" />
    </>
  ),
  bloom: (
    <>
      <path d="M10 14c0 9 5 14 11 14s9-4 9-9z" />
      <ellipse cx="20" cy="16.5" rx="10.5" ry="4" transform="rotate(14 20 16.5)" {...LIT} />
      <path d="M14 32.5h13" />
    </>
  ),
  pendant: (
    <>
      <path d="M20 2v13" />
      <path d="M8 25c1-7 6-10 12-10s11 3 12 10z" {...LIT} />
    </>
  ),
  ceiling: (
    <>
      <path d="M10 5h20" />
      <path d="M7 10h26c0 7-6 10-13 10S7 17 7 10z" {...LIT} />
    </>
  ),
  ceilingPanel: (
    <>
      <path d="M10 4h20" />
      <path d="M11 9h18l6 11H5z" {...LIT} />
      <path d="M12 26l-2 5M20 26v5M28 26l2 5" {...BURNS} />
    </>
  ),
  spot: (
    <>
      <path d="M13 5h14l-2 9H15z" />
      <path d="M15 14h10l6 17H9z" {...LIT} stroke="none" />
      <path d="M15 14h10" />
    </>
  ),
  wall: (
    <>
      <path d="M13 12h14v12H13z" />
      <path d="M13 9 9 2h22l-4 7zM13 27l-4 7h22l-4-7z" {...LIT} stroke="none" />
    </>
  ),
  hexPanels: (
    <>
      <path d="M13 4.5 19.5 8v7.5L13 19l-6.5-3.5V8zM26.5 4.5 33 8v7.5L26.5 19 20 15.5V8zM19.75 17 26.25 20.5V28l-6.5 3.5-6.5-3.5v-7.5z" {...LIT} />
    </>
  ),
  squarePanels: (
    <>
      <path d="M7 4h11v11H7zM19.5 4h11v11h-11zM19.5 16.5h11v11h-11zM7 16.5h11v11H7z" {...LIT} />
    </>
  ),
  trianglePanels: (
    <>
      <path d="M4 26 12 12l8 14zM13.5 11h16l-8 14zM23 26l8-14 8 14z" {...LIT} transform="translate(-1.5 -1)" />
    </>
  ),
  lightLines: (
    <>
      <path d="M4 25h9l5-9-5-9M18 16h9l5 9M27 16l5-9" {...BURNS} />
    </>
  ),
  neonRope: (
    <>
      <path d="M10 28a7 7 0 0 1 0-14 10 10 0 0 1 18-3 8.5 8.5 0 0 1 2 17z" {...BURNS} />
    </>
  ),
  lightstrip: (
    <>
      <path d="M4 12h22a5 5 0 0 1 0 10H9a4 4 0 0 0 0 8h27" {...BURNS} />
    </>
  ),
  tube: (
    <>
      <rect x="3" y="14" width="34" height="7" rx="3.5" {...LIT} />
      <path d="M7 14v7M33 14v7" />
    </>
  ),
  bulb: (
    <>
      <path d="M15 25c0-4-5-6-5-12a10 10 0 0 1 20 0c0 6-5 8-5 12z" {...LIT} />
      <path d="M15.5 29h9M17.5 32.5h5" />
    </>
  ),
};

export function LampGlyph({ look }: { look: LampFamily }) {
  return (
    <svg viewBox="0 0 40 36" width={40} height={36} fill="none" stroke="var(--lm-ink)" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true" data-look={look}>
      {DRAWN[look]}
    </svg>
  );
}
