// The room as the followed screen has it: what is said of a screen on the TV wall, that its strip lies along it and
// that the wall is behind it, holds for one at any angle once the plan is turned round its middle to there.
import { type FurniturePlacement, type RoomCorner, screenTurn, type TvAnchorPlacement } from "@/shared/contracts/roomMap";

type Box = Pick<FurniturePlacement, "x" | "y" | "width" | "height">;

export const middleOf = ({ x, y, width, height }: Box): RoomCorner => ({ x: x + width / 2, y: y + height / 2 });

/** `degrees` about `middle`, clockwise as the plan is seen. Not turned, the point is the one given. */
export function turnedAbout(middle: RoomCorner, degrees: number): <T extends RoomCorner>(point: T) => T {
  if (degrees === 0) return (point) => point;
  const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  return (point) => {
    const [dx, dy] = [point.x - middle.x, point.y - middle.y];
    return { ...point, x: middle.x + dx * c - dy * s, y: middle.y + dx * s + dy * c };
  };
}

/** From the plan to where the screen faces the plan's foot, about its middle. */
export const facingFoot = (tv: TvAnchorPlacement) => turnedAbout(middleOf(tv), -screenTurn(tv));
/** And back. */
export const asItStands = (tv: TvAnchorPlacement) => turnedAbout(middleOf(tv), screenTurn(tv));

/** A piece the same way, with its own angle. */
export function pieceTurnedAbout<T extends Box & { rotation?: number }>(piece: T, middle: RoomCorner, degrees: number): T {
  if (degrees === 0) return piece;
  const at = turnedAbout(middle, degrees)(middleOf(piece));
  return { ...piece, x: at.x - piece.width / 2, y: at.y - piece.height / 2, rotation: ((((piece.rotation ?? 0) + degrees) % 360) + 360) % 360 };
}

/** Which way a screen turned so throws its light, on the plan: down it while it is not turned. */
export function facingOf(turn: number): RoomCorner {
  if (turn === 0) return { x: 0, y: 1 };
  const a = (turn * Math.PI) / 180;
  return { x: -Math.sin(a), y: Math.cos(a) };
}

/** Half of what a screen covers along the plan's two axes, by its width alone. */
export function screenReach(width: number, turn: number): { x: number; y: number } {
  if (turn === 0) return { x: width / 2, y: 0 };
  const a = (turn * Math.PI) / 180;
  return { x: (Math.abs(Math.cos(a)) * width) / 2, y: (Math.abs(Math.sin(a)) * width) / 2 };
}
