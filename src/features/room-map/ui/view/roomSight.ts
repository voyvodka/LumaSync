import type { Project } from "@/features/room-view/ui/RoomView3D";

/** Where the room's points are on screen, for what is drawn over it: told after each frame, and read by what comes in
 *  between two, since a room at rest draws none. */
export interface RoomSight {
  show: (project: Project) => void;
  project: () => Project | null;
  listen: (onFrame: () => void) => () => void;
}

export function createRoomSight(): RoomSight {
  let last: Project | null = null;
  const listeners = new Set<() => void>();
  return {
    show(project) {
      last = project;
      for (const onFrame of listeners) onFrame();
    },
    project: () => last,
    listen(onFrame) {
      listeners.add(onFrame);
      return () => void listeners.delete(onFrame);
    },
  };
}
