import type { ReactNode } from "react";

import type { LampFamily } from "@/features/room-view/model/lampFamily";

/** What of it is lit: a face, or a line that shines. In amber, or in the colour a list gives it (`LookMark`). */
const LIT = { fill: "var(--lm-lit, color-mix(in srgb, var(--lm-amber) 55%, transparent))" };
const BURNS = { stroke: "var(--lm-burns, var(--lm-amber))", strokeWidth: 2.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;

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
  headset: (
    <>
      <path d="M9 21v-3a11 11 0 0 1 22 0v3" />
      <path d="M8 20h5v10H9.5a2.5 2.5 0 0 1-2.5-2.5V21a1 1 0 0 1 1-1zM32 20h-5v10h3.5a2.5 2.5 0 0 0 2.5-2.5V21a1 1 0 0 0-1-1z" {...LIT} />
    </>
  ),
  headsetStand: (
    <>
      <path d="M20 9v20M12 9a8 8 0 0 1 16 0M12 9v8M28 9v8" />
      <rect x="11" y="29" width="18" height="4" rx="2" {...LIT} />
    </>
  ),
  keyboard: (
    <>
      <rect x="2.5" y="11" width="35" height="14" rx="2.5" {...LIT} />
      <path d="M7 15.5h2M12 15.5h2M17 15.5h2M22 15.5h2M27 15.5h6M7 20.5h3M13 20.5h12M28 20.5h5" />
    </>
  ),
  keyboardCompact: (
    <>
      <rect x="7" y="11" width="26" height="14" rx="2.5" {...LIT} />
      <path d="M11 15.5h2M16 15.5h2M21 15.5h2M26 15.5h3M11 20.5h3M17 20.5h7M27 20.5h2" />
    </>
  ),
  keypad: (
    <>
      <path d="M10 6h20a2 2 0 0 1 2 2v17a7 7 0 0 1-7 6H12a4 4 0 0 1-4-4V8a2 2 0 0 1 2-2z" {...LIT} />
      <path d="M13 11h3M19 11h3M25 11h3M13 17h3M19 17h3M25 17h3M13 23h3M19 23h3" />
    </>
  ),
  mouse: (
    <>
      <rect x="12" y="5" width="16" height="26" rx="8" />
      <path d="M20 10v5M15 25c2 3 8 3 10 0" {...BURNS} />
    </>
  ),
  mousePad: (
    <>
      <rect x="4" y="8" width="32" height="20" rx="3" {...BURNS} />
      <rect x="22" y="13" width="7" height="10" rx="3.5" />
    </>
  ),
  gamepad: (
    <>
      <path d="M12 10h16c5 0 7 5 7.5 11 .4 5-4 7-7 3.5L26 22H14l-2.5 2.5C8.5 28 4.100 26 4.5 21 5 15 7 10 12 10z" />
      <path d="M12 14v5M9.5 16.5h5" />
      <path d="M17.5 13h5M26 15h.01M29 18h.01" {...BURNS} />
    </>
  ),
  wheel: (
    <>
      <circle cx="20" cy="18" r="13" />
      <circle cx="20" cy="18" r="4" {...LIT} />
      <path d="M7.5 16 16 17M32.5 16 24 17M20 22v9" />
    </>
  ),
  speakers: (
    <>
      <rect x="5" y="5" width="12" height="24" rx="2" />
      <rect x="23" y="5" width="12" height="24" rx="2" />
      <circle cx="11" cy="20" r="4" {...LIT} />
      <circle cx="29" cy="20" r="4" {...LIT} />
      <path d="M11 10.5h.01M29 10.5h.01M6 33h10M24 33h10" {...BURNS} />
    </>
  ),
  microphone: (
    <>
      <rect x="14.5" y="3" width="11" height="17" rx="5.5" {...LIT} />
      <path d="M10 14v2a10 10 0 0 0 20 0v-2M20 26v6M13 32.5h14" />
    </>
  ),
  laptop: (
    <>
      <rect x="8" y="6" width="24" height="17" rx="2" />
      <path d="M8 23h24l4 6H4z" {...LIT} />
    </>
  ),
  pcTower: (
    <>
      <rect x="11" y="3" width="18" height="30" rx="2" />
      <path d="M15 8h10M15 12h10" />
      <circle cx="20" cy="23" r="5" {...LIT} />
    </>
  ),
  pcShowcase: (
    <>
      <path d="M5 6h30v26H5zM26 6v26" />
      <circle cx="30.5" cy="12" r="3" {...LIT} />
      <circle cx="30.5" cy="19" r="3" {...LIT} />
      <circle cx="30.5" cy="26" r="3" {...LIT} />
      <path d="M9 11h12v10H9zM9 26h12" />
    </>
  ),
  gamingChair: (
    <>
      <path d="M14 4h12l2 15H12z" />
      <path d="M17 7v9M23 7v9" {...BURNS} />
      <path d="M10 19h20v5H10zM20 24v6M12 33l8-3 8 3" />
    </>
  ),
  deskDevice: (
    <>
      <rect x="9" y="8" width="22" height="22" rx="4" />
      <path d="M14 25h12" {...BURNS} />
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
