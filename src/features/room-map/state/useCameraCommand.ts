import { useCallback, useState } from "react";

import type { CameraCommand } from "@/features/room-view/ui/RoomView3D";

/** The camera's corner buttons as commands the 3D view reads: `seq` tells two presses apart. */
export function useCameraCommand() {
  const [command, setCommand] = useState<CameraCommand | undefined>(undefined);
  const send = useCallback((kind: CameraCommand["kind"], far = false) => setCommand((c) => ({ kind, far, seq: (c?.seq ?? 0) + 1 })), []);
  return [command, send] as const;
}
