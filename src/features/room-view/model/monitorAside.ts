import type { FurniturePlacement, TvAnchorPlacement } from "@/shared/contracts/roomMap";

import { coveredPieces } from "./deskPlan";

/** Room for the monitor's foot, in from the edge of the top. */
const FOOT_M = 0.1;

/**
 * How far, in metres on the plan, a monitor goes aside of its place beside the desk's middle when the desk is turned by
 * `turnDeg`: it faces the room and does not go round, so one left of the middle ended beside a long desk turned to
 * the wall. Not at all while its foot is on the top, else onto the nearest place there that is wide enough for it.
 */
export function monitorAside(desk: FurniturePlacement, tv: TvAnchorPlacement, turnDeg: number): { x: number; y: number } {
  const off = { x: tv.x + tv.width / 2 - desk.x - desk.width / 2, y: tv.y + tv.height / 2 - desk.y - desk.height / 2 };
  const topsAt = (rotation: number) =>
    coveredPieces({ ...desk, rotation }).map((part) => {
      const a = (rotation * Math.PI) / 180;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      const [mx, my] = [part.x + part.width / 2 - desk.x - desk.width / 2, part.y + part.height / 2 - desk.y - desk.height / 2];
      const [dx, dy] = [off.x - mx, off.y - my];
      return { c, s, mx, my, x: dx * c + dy * s, y: dy * c - dx * s, hw: part.width / 2, hd: part.height / 2 };
    });
  const inFromEdge = (tops: ReturnType<typeof topsAt>) => Math.max(...tops.map(({ x, y, hw, hd }) => Math.min(hw - Math.abs(x), hd - Math.abs(y))));
  const stood = desk.rotation ?? 0;
  const tops = topsAt(stood + turnDeg);
  if (inFromEdge(tops) >= Math.min(FOOT_M, inFromEdge(topsAt(stood))) - 1e-6) return { x: 0, y: 0 };
  const ways = tops.map(({ c, s, mx, my, x, y, hw, hd }) => {
    const [w, h] = [tv.width / 2, tv.height / 2];
    const held = (at: number, half: number, own: number) => Math.min(Math.max(at, Math.min(own - half, 0)), Math.max(half - own, 0));
    const [lx, ly] = [held(x, hw, Math.abs(w * c) + Math.abs(h * s)), held(y, hd, Math.abs(w * s) + Math.abs(h * c))];
    return { x: mx + lx * c - ly * s - off.x, y: my + lx * s + ly * c - off.y };
  });
  return ways.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))[0]!;
}
