import type { DeskLegs } from "@/shared/contracts/roomMap";

/** Each kind of legs seen from the front, under one top. */
const LEGS: Record<DeskLegs, string> = {
  frame: "M4 5V14M18 5V14M2.5 14H5.5M16.5 14H19.5",
  wood: "M5 5L3 14M17 5L19 14",
  lift: "M6.5 5V14M15.5 5V14M3.5 14H9.5M12.5 14H18.5",
  drawers: "M3 5V14M12.5 5H19V14H12.5ZM12.5 8H19M12.5 11H19",
  wall: "M3.5 5V9H18.5V5M11 5V9M3.5 9V11M18.5 9V11",
};

export function DeskLegsMark({ legs }: { legs: DeskLegs }) {
  return (
    <svg viewBox="0 0 22 16" width={22} height={16} fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1.5 4H20.5" strokeWidth={2} />
      <path d={LEGS[legs]} />
    </svg>
  );
}
