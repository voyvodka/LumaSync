import { type ComponentType, type CSSProperties, lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { useWindowPresence, type WindowPresence } from "@/features/shell/windowVisibility";
import { useLateFlag } from "@/shared/lib/useHeldFlag";

import { hexCss, type RoomMood, roomMood } from "../model/roomMood";
import type { RoomView3DProps } from "./RoomView3D";
import styles from "./RoomView3DHost.module.css";

// Behind an `import()`, so three.js is read only once a room is to be drawn.
let loaded: typeof import("./RoomView3D") | null = null;
const load = () =>
  import("./RoomView3D").then(
    (module) => {
      loaded = module;
      return module;
    },
    // Told to the map like any other room that cannot be drawn, instead of to the window's error boundary.
    (error: unknown) => {
      // React keeps what a lazy component resolved to, so the next try needs one that has not failed.
      RoomView3D = lazy<ComponentType<RoomView3DProps>>(load);
      return {
        default: function Unloaded({ onFail }: RoomView3DProps) {
          useEffect(() => onFail(error), [onFail]);
          return null;
        },
      };
    },
  );
let RoomView3D = lazy<ComponentType<RoomView3DProps>>(load);

/** Flicking between this window and another, or across Spaces, rebuilt the room on every return. */
export const COVERED_KEEP_MS = 30_000;

/** A rebuild with three.js already loaded usually draws within this, so its wait never shows. */
const WAIT_SHOWN_AFTER_MS = 200;
let drawnOnce = false;

// Covered only keeps a room that was on screen: one never seen is not built behind another window.
function useKeptOnScreen(presence: WindowPresence): boolean {
  const [expired, setExpired] = useState(presence !== "visible");
  useEffect(() => {
    if (presence !== "covered") {
      setExpired(presence === "hidden");
      return;
    }
    const timer = setTimeout(() => setExpired(true), COVERED_KEEP_MS);
    return () => clearTimeout(timer);
  }, [presence]);
  return presence === "visible" || (presence === "covered" && !expired);
}

/** From straight above there is no sky to see: one dark ground, for what is drawn over it to read on. */
const FLAT = { "--lm-room-sky-top": "var(--lm-room-night-edge)", "--lm-room-sky-mid": "var(--lm-room-night-edge)" } as CSSProperties;

function skyStyle(mood: RoomMood): CSSProperties {
  return { "--lm-room-sky-top": hexCss(mood.sky.top), "--lm-room-sky-mid": hexCss(mood.sky.mid) } as CSSProperties;
}

/** The 3D room, filling its slot. It holds a WebGL context only while the window is on screen:
 *  put away, it unmounts and hands everything back at once; covered, after `COVERED_KEEP_MS`. */
export function RoomView3DHost(props: Omit<RoomView3DProps, "onDrawn" | "onLost">) {
  const { t } = useTranslation();
  // One for as long as this is mounted: the try after a failure is a new mount.
  const [View] = useState(() => RoomView3D);
  const kept = useKeptOnScreen(useWindowPresence());
  // A parked view is adopted already drawn: switching faces must not flash the wait.
  const [drawn, setDrawn] = useState(() => loaded?.parkedViewReady(props.above) ?? false);
  if (!kept && drawn) setDrawn(false);
  const handleDrawn = useCallback(() => {
    drawnOnce = true;
    setDrawn(true);
  }, []);
  const handleLost = useCallback(() => setDrawn(false), []);
  // The first open carries on from the map's own loading line, so a delay would blink it.
  const [firstOpen] = useState(() => !drawnOnce);
  // Not held for a minimum: the room drawn under it is the answer, so the line goes as it comes in.
  const late = useLateFlag(kept && !drawn, WAIT_SHOWN_AFTER_MS);
  const waiting = kept && !drawn && (firstOpen || late);
  if (!kept) return null;
  return (
    <div className={styles.stage} data-testid="room-view-3d" style={props.above ? FLAT : skyStyle(props.mood ?? roomMood(null))}>
      <Suspense fallback={null}>
        <View {...props} onDrawn={handleDrawn} onLost={handleLost} />
      </Suspense>
      <span className={styles.waiting} data-shown={waiting || undefined} role="status" aria-hidden={!waiting}>
        {t("roomMap:loading")}
      </span>
    </div>
  );
}
