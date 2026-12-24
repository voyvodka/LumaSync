import type { ApplyOptions } from "./useRoomMapState";

/** An edit of some of one object's fields as a gesture: a run over the same fields is one undo step and one save. */
export const fieldGesture = (object: string, patch: object, held?: boolean): ApplyOptions => ({
  gesture: `${object}:${Object.keys(patch).sort().join(",")}`,
  continued: held,
});
