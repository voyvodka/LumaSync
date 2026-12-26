// useUIMode — compact/full layout mode hook. Sequential transition
// (fade out → resize → mount + fade in), deliberately not a cross-fade —
// see docs/architecture/ui-and-shell.md. A call during a transition joins it.
// The interface size changes through the same three phases.

import { useState, useCallback, useRef } from "react";
import type { UIMode, UiZoom } from "@/shared/contracts/shell";
import { prefersReducedMotion } from "@/shared/lib/motion";
import { leaveBeside } from "./besideApi";
import { noteErrand, noteKeptCompact } from "./windowErrand";
import { framedUiZoom, keepFrame, lendFrame, resizeToMode, takeFrameBack, windowLifecycleSettled, type LentFrame } from "./windowLifecycle";
import { waitForFrames } from "./frameWait";
import { applyChromeScale } from "./useUiZoom";
import { setCurrentWebviewZoom } from "./windowApi";

/** Fade-out / fade-in duration. Kept short so total transition feels snappy. */
export const UI_MODE_FADE_DURATION_MS = 160;
/**
 * Easing applied to both the CSS opacity fade and the window resize. Matches
 * `easeOutCubic` used by `animateWindowRect` so the two halves of the
 * transition feel like one continuous motion.
 */
export const UI_MODE_FADE_TIMING = "cubic-bezier(0.33, 1, 0.68, 1)";
/** Safety net: never hang the chain if `transitionend` misfires. */
const FADE_SAFETY_TIMEOUT_MS = UI_MODE_FADE_DURATION_MS + 120;

/** The window takes its new size at once with motion reduced. */
const stillResize = () => (prefersReducedMotion() ? { animate: false } : {});

function waitForOpacityTransition(el: HTMLElement | null): Promise<void> {
  // Nothing fades: the content only has to be painted hidden, or shown, before the next phase.
  if (prefersReducedMotion()) return waitForFrames(2);
  return new Promise((resolve) => {
    if (!el) {
      resolve();
      return;
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      el.removeEventListener("transitionend", onEnd);
      resolve();
    };

    const onEnd = (event: TransitionEvent) => {
      if (event.target !== el) return;
      if (event.propertyName !== "opacity") return;
      finish();
    };

    el.addEventListener("transitionend", onEnd);
    setTimeout(finish, FADE_SAFETY_TIMEOUT_MS);
  });
}

export function useUIMode() {
  const [currentMode, setCurrentMode] = useState<UIMode>("compact");
  // A link in compact opened this full window: the window button leads back, and the saved mode is not touched.
  const [onErrand, setOnErrand] = useState(false);
  const [isContentVisible, setIsContentVisible] = useState(true);
  const contentRef = useRef<HTMLDivElement>(null);
  const inFlightRef = useRef<Promise<void> | null>(null);
  // An interface-size pass in flight: a mode switch waits for it rather than joining it.
  const zoomPassRef = useRef<Promise<void> | null>(null);
  const currentModeRef = useRef(currentMode);
  currentModeRef.current = currentMode;
  const onErrandRef = useRef(onErrand);
  onErrandRef.current = onErrand;

  /** The window as the page finds it at boot. */
  const openIn = useCallback((mode: UIMode, errand: boolean) => {
    // Written here too: what waits for no render, a visit beside the tray icon, reads them at once.
    currentModeRef.current = mode;
    onErrandRef.current = errand;
    setCurrentMode(mode);
    setOnErrand(errand);
  }, []);

  // Compact beside the tray icon: Rust has the frame, and this is what the page goes back to.
  const visitRef = useRef<{ frame: LentFrame; errand: boolean } | null>(null);

  /** Lays compact out for the frame beside the icon, with the window hidden: no fade and no resize. */
  const beginVisit = useCallback(async (): Promise<void> => {
    // The window can be closed over a switch, which then ends unseen.
    while (zoomPassRef.current !== null || inFlightRef.current !== null) await (zoomPassRef.current ?? inFlightRef.current);
    visitRef.current ??= { frame: lendFrame(), errand: onErrandRef.current };
    openIn("compact", false);
  }, [openIn]);

  /** The visit is over, and Rust has put the frame back; or the user moved it and compact stays. */
  const endVisit = useCallback(async (kept: boolean): Promise<void> => {
    const visit = visitRef.current;
    visitRef.current = null;
    if (visit === null) return;
    if (kept) {
      noteKeptCompact();
      keepFrame();
      return;
    }
    openIn(visit.frame.mode, visit.errand);
    await takeFrameBack(visit.frame);
  }, [openIn]);

  // The one owner of the window's compact/full size: every caller comes through
  // here, and a caller arriving mid-transition awaits the running one instead of
  // starting a second resize animation against it.
  const switchUIMode = useCallback((nextMode: UIMode, opts?: { errand?: boolean }): Promise<void> => {
    // A zoom pass never targets a mode, so joining it would drop this one: run after it instead.
    const zoomPass = zoomPassRef.current;
    if (zoomPass !== null) return zoomPass.then(() => switchUIModeRef.current(nextMode, opts));
    if (inFlightRef.current !== null) return inFlightRef.current;
    if (nextMode === currentModeRef.current) return Promise.resolve();

    const run = (async () => {
      try {
        // Phase 1: fade the current layout out. Backdrop stays visible.
        setIsContentVisible(false);
        await waitForOpacityTransition(contentRef.current);

        // Phase 2: resize the Tauri window while the backdrop is the only
        // thing visible, so reflow of either layout is invisible to the user.
        // From beside the tray icon it goes back to its own place first, and is the window it was there.
        const visit = visitRef.current;
        visitRef.current = null;
        if (visit !== null) {
          await leaveBeside();
          await takeFrameBack(visit.frame);
        }
        const isThere = visit?.frame.mode === nextMode;
        const errand = isThere ? visit.errand : nextMode === "full" && opts?.errand === true;
        // Neither the errand nor the way back chooses what the next launch opens.
        const passing = errand || onErrandRef.current ? { remember: false } : {};
        if (!isThere) await resizeToMode(nextMode, { ...passing, ...stillResize() });
        noteErrand(errand);

        // Phase 3: swap the mode so the new layout mounts at the final
        // window size, wait one paint cycle to ensure it renders at
        // opacity 0, then trigger the fade-in.
        currentModeRef.current = nextMode;
        onErrandRef.current = errand;
        setCurrentMode(nextMode);
        setOnErrand(errand);
        await waitForFrames(2);
        setIsContentVisible(true);
        await waitForOpacityTransition(contentRef.current);
      } catch (err) {
        console.error("[LumaSync] switchUIMode failed:", err);
      } finally {
        // Idempotent on success. On a failed resize the old layout fades back
        // in rather than staying at opacity 0 with pointer events off.
        setIsContentVisible(true);
        inFlightRef.current = null;
      }
    })();
    inFlightRef.current = run;
    return run;
  }, []);
  const switchUIModeRef = useRef(switchUIMode);
  switchUIModeRef.current = switchUIMode;

  // Settings → Interface size. The webview's zoom reflows the whole page at once, so it is applied
  // while only the backdrop shows, together with the title bar's counter-scale and the frame's
  // refit. A size chosen while a run is going is taken by that run's next pass.
  const pendingZoomRef = useRef<UiZoom | null>(null);
  const zoomRunRef = useRef<Promise<void> | null>(null);
  // The webview's own zoom, apart from the frame's: a failed refit leaves the two different.
  const webviewZoomRef = useRef<number | null>(null);
  const applyUiZoom = useCallback((zoom: UiZoom): Promise<void> => {
    pendingZoomRef.current = zoom;
    if (zoomRunRef.current !== null) return zoomRunRef.current;

    const rezoom = async (target: UiZoom) => {
      const from = framedUiZoom();
      // The boot read already zoomed and framed the window; hydration arriving after it is not a change.
      if (target / 100 === from && target / 100 === (webviewZoomRef.current ?? from)) {
        applyChromeScale(target);
        return;
      }
      try {
        setIsContentVisible(false);
        await waitForOpacityTransition(contentRef.current);
        // Sizes chosen during the fade (⌘+ held) land in this one pass, the latest of them.
        const size = pendingZoomRef.current ?? target;
        pendingZoomRef.current = null;
        await setCurrentWebviewZoom(size / 100);
        webviewZoomRef.current = size / 100;
        applyChromeScale(size);
        await resizeToMode(currentModeRef.current, {
          zoom: size / 100,
          fromZoom: from,
          ...stillResize(),
        });
        await waitForFrames(2);
        setIsContentVisible(true);
        await waitForOpacityTransition(contentRef.current);
      } catch (err) {
        console.error("[LumaSync] changing the interface size failed:", err);
      } finally {
        setIsContentVisible(true);
      }
    };

    const run = (async () => {
      try {
        // Outside any published pass: a mode switch during boot must not wait on this.
        await windowLifecycleSettled();
        while (pendingZoomRef.current !== null) {
          // A mode switch in flight sizes the frame first; it read the zoom it framed for.
          while (inFlightRef.current !== null) await inFlightRef.current;
          const target = pendingZoomRef.current;
          if (target === null) break;
          pendingZoomRef.current = null;
          const pass = rezoom(target);
          zoomPassRef.current = pass;
          try {
            await pass;
          } finally {
            zoomPassRef.current = null;
          }
        }
      } finally {
        zoomRunRef.current = null;
      }
    })();
    zoomRunRef.current = run;
    return run;
  }, []);

  return {
    currentMode,
    onErrand,
    isContentVisible,
    contentRef,
    switchUIMode,
    applyUiZoom,
    openIn,
    beginVisit,
    endVisit,
  } as const;
}
