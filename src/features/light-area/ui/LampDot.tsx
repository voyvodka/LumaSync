import { useEffect, useRef } from "react";

import type { RoomLights } from "@/features/room-view/state/useRoomLights";

import styles from "./LampDot.module.css";

/** The mean of what its parts show, as light. */
function meanOf(parts: readonly Uint8Array[]): string {
  const channel = (at: number) => Math.round((parts.reduce((sum, part) => sum + part[at]! ** 2.2, 0) / parts.length) ** (1 / 2.2));
  return `rgb(${channel(0)} ${channel(1)} ${channel(2)})`;
}

/** The lamp's colour now: a ring while it has none. Painted past React, up to 15 times a second. */
export function LampDot({ channelIds, listen }: { channelIds: readonly number[]; listen: RoomLights["listen"] }) {
  const dot = useRef<HTMLSpanElement>(null);
  useEffect(
    () =>
      listen((colours) => {
        const parts = channelIds.flatMap((id) => colours?.lamps.get(id) ?? []);
        if (dot.current) dot.current.style.backgroundColor = parts.length > 0 ? meanOf(parts) : "";
      }),
    [channelIds, listen],
  );
  return <span ref={dot} className={styles.dot} aria-hidden data-testid={`lamp-dot-${channelIds[0]}`} />;
}
