import { useEffect, useState } from "react";

import { isHuePaired } from "@/features/hue/model/hueStartConfig";
import { shellStore } from "@/features/persistence/shellStore";
import type { ShellState } from "@/shared/contracts/shell";
import { parseCommandError } from "@/shared/contracts/status";

import { type RoomMapHueArea, UNREAD_HUE_AREA } from "../model/roomHueArea";

/** What of the settings it is read from. */
const READ_FROM = ["lastHueAreaId", "lastHueBridge", "credentialStorageBackend", "hueAppKey"] as const satisfies readonly (keyof ShellState)[];

/** The area the room map's Hue channels and zones belong to, as saved: Rust changes it too, when an area is
 *  deleted or a delete is undone while the map is open. */
export function useRoomMapHueArea(): RoomMapHueArea {
  const [area, setArea] = useState<RoomMapHueArea>(UNREAD_HUE_AREA);

  // We do not mount useHueOnboarding here to keep the editor decoupled from the
  // onboarding state machine; the area id alone is enough to author zones.
  useEffect(() => {
    let cancelled = false;
    const read = () =>
      void shellStore
        .load()
        .then((state) => {
          if (cancelled) return;
          // The editor deliberately stops at what is saved: anything beyond needs `useHueOnboarding`,
          // and mounting that state machine here for a header is too much.
          setArea({
            hueAreaId: state.lastHueAreaId ?? null,
            hueBridgeConfigured: isHuePaired(state),
            hueBridgeIp: state.lastHueBridge?.ip ?? null,
          });
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          console.warn(`[LumaSync] Room map Hue area not read: ${parseCommandError(error).message}`);
          setArea((was) => ({ ...was }));
        });
    read();
    const stop = shellStore.onSaved((saved) => {
      if (READ_FROM.some((key) => key in saved)) read();
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, []);

  return area;
}
