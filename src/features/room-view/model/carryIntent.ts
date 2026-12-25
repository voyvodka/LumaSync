import type { Aimed } from "../ui/aboveView";
import type { PickKind } from "./picking";

/** What the 3D room can pick up and carry. */
export const CARRIED_KINDS: ReadonlySet<PickKind> = new Set<PickKind>(["furniture", "tv", "light", "picture", "window", "door"]);

/**
 * Whether a press starts carrying what it landed on: only the piece already selected does. A drag
 * that began on any piece used to carry it, so turning the room from over the sofa moved the sofa;
 * now the first click selects and a drag from anything else turns the room.
 */
export function pressStartsCarry(
  picked: { id: string; kind: PickKind } | undefined,
  selectedId: string | null,
  carried: ReadonlySet<PickKind> = CARRIED_KINDS,
): boolean {
  return picked !== undefined && picked.id === selectedId && carried.has(picked.kind);
}

/** What a drag from a press seen from above is on: the floor before a window or a door is bare floor until that is picked. */
export const draggedFrom = (aimed: Aimed | null, selected: string | null | undefined): string | null => (aimed && !(aimed.floor && aimed.id !== selected) ? aimed.id : null);
