// PreviewBarApp — root of the `led-control-popup` webview: the bar over the lit screen, with the
// user's own screen and the six test pictures. It draws itself and says how large that is; where it
// stands, whether it is open and what plays are Rust's (`commands/preview/bar.rs`).

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";

import { dragCurrentWindow } from "@/features/shell/windowApi";
import { detectPlatform, handleDragRegionPress, startWindowDrag } from "@/features/shell/windowDragApi";
import { PREVIEW_STATUS, type PreviewSession } from "@/shared/contracts/preview";
import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { IconChevronDown, IconClose } from "@/shared/ui/icons";

import {
  closePreview,
  expandPreviewBar,
  fitPreviewBar,
  setPreviewSceneBlackBorders,
  setPreviewSceneBrightness,
} from "../previewApi";
import { lightsLine } from "../lightsLine";
import { createLatestSender } from "../state/latestSender";
import { usePicturePress } from "../state/usePicturePress";
import { usePreviewSession } from "../state/usePreviewSession";
import { BarTiles, OWN_SCREEN, type BarChoice } from "./BarTiles";
import { PictureSettings } from "./PictureSettings";
import { PictureSwatch } from "./PictureSwatch";
import styles from "./PreviewBarApp.module.css";

type OpenSession = Exclude<PreviewSession, { state: "closed" }>;

/** What the bar's last line says; `quiet` is no trouble. */
interface BarLine {
  text: string;
  /** What of it the small bar has room for. */
  short?: string;
  tone: "quiet" | "trouble";
}

/** How far the pointer goes before a press on the small bar is a drag of it. */
const DRAG_STARTS_PX = 4;

export function PreviewBarApp() {
  const session = usePreviewSession();
  // The window outlives its session, hidden, and is there before the first answer: nothing to show.
  if (session === null || session.state === "closed") return null;
  return <Bar session={session} />;
}

/** Says the size of what it is on each time that changes. */
function useFit() {
  const ref = useRef<HTMLDivElement | null>(null);
  const send = useMemo(() => createLatestSender(fitPreviewBar), []);
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar) return undefined;
    const say = () => {
      const { width, height } = bar.getBoundingClientRect();
      if (width > 0 && height > 0) send({ width, height });
    };
    say();
    const observer = new ResizeObserver(say);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [send]);
  return ref;
}

function Bar({ session }: { session: OpenSession }) {
  const { t } = useTranslation();
  const { pending, failure, press } = usePicturePress();
  const [closeFailed, setCloseFailed] = useState(false);
  const [explained, setExplained] = useState<string | null>(null);
  const playing = session.state === "scene" ? session : null;
  const { bar } = session;

  const pick = useCallback(
    (choice: BarChoice) => {
      setExplained(null);
      setCloseFailed(false);
      if (choice !== OWN_SCREEN || playing !== null || pending !== null) press(choice === OWN_SCREEN ? null : choice);
    },
    [playing, pending, press],
  );

  const close = useCallback(() => {
    void closePreview().then((result) => {
      if (result.status.code === PREVIEW_STATUS.CLOSE_FAILED) setCloseFailed(true);
    });
  }, []);

  // The first Escape is the user's own screen, the second turns it off. Heard while the bar has the
  // focus, which a press on a tile gives it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (playing !== null || (pending !== null && pending.picture !== null)) pick(OWN_SCREEN);
      else close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [playing, pending, pick, close]);

  const lights = lightsLine(session.lights);
  const lightsSay: BarLine | null = lights && {
    text: lights.words.map((word) => t(word)).join(" · "),
    short: t(lights.words[0]!),
    tone: lights.tone,
  };

  const line: BarLine | null = closeFailed
    ? { text: t("preview:status.PREVIEW_CLOSE_FAILED"), tone: "trouble" }
    : failure !== null
      ? { text: t(failure), tone: "trouble" }
      : explained !== null
        ? { text: explained, tone: "quiet" }
        : session.ledsHeldForCapture && lights?.tone !== "trouble"
          ? { text: t("preview:bar.ledsHeld"), tone: "quiet" }
          : lightsSay;

  return (
    <div className={styles.window} data-up={bar.opensUp || undefined} data-side={bar.side}>
      {bar.open ? (
        <OpenBar
          narrow={bar.narrow}
          value={playing?.scene ?? OWN_SCREEN}
          pending={pending === null ? null : (pending.picture ?? OWN_SCREEN)}
          onPick={pick}
          onClose={close}
          line={line}
          settings={
            playing === null ? null : (
              <PictureSettings
                session={playing}
                onBrightness={sendBrightness}
                onBlackBars={sendBlackBars}
                explained={explained}
                onExplain={setExplained}
              />
            )
          }
        />
      ) : (
        <SmallBar line={line?.tone === "trouble" ? (line.short ?? line.text) : null} />
      )}
    </div>
  );
}

const sendBrightness = createLatestSender(setPreviewSceneBrightness);
const sendBlackBars = createLatestSender(setPreviewSceneBlackBorders);

interface OpenBarProps {
  narrow: boolean;
  value: BarChoice;
  pending: BarChoice | null;
  onPick: (choice: BarChoice) => void;
  onClose: () => void;
  settings: React.ReactNode;
  line: BarLine | null;
}

function OpenBar({ narrow, value, pending, onPick, onClose, settings, line }: OpenBarProps) {
  const { t } = useTranslation();
  const ref = useFit();
  const pressed = useRef(0);

  // Opened from the keyboard the window has the focus and nothing in it does; a press puts it where
  // it landed, a moment after the window has it.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enter = () => {
      const before = pressed.current;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (pressed.current !== before || document.activeElement !== document.body) return;
        ref.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
      }, 60);
    };
    if (document.hasFocus()) enter();
    window.addEventListener("focus", enter);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", enter);
    };
  }, [ref]);

  return (
    <div
      ref={ref}
      className={styles.bar}
      data-narrow={narrow || undefined}
      role="toolbar"
      aria-label={t("preview:bar.label")}
      data-tauri-drag-region
      onPointerDownCapture={() => {
        pressed.current += 1;
      }}
      onMouseDown={(event: MouseEvent<HTMLElement>) => {
        // Tauri's script would zoom the window on a double press.
        if (event.detail >= 2) event.stopPropagation();
        else handleDragRegionPress(event);
      }}
      data-testid="preview-bar"
    >
      <div className={styles.head} data-tauri-drag-region>
        <span className={styles.grip} data-tauri-drag-region title={t("preview:bar.drag")} />
        <BarTiles value={value} pending={pending} narrow={narrow} onPick={onPick} />
      </div>
      {settings === null ? null : <div className={styles.part}>{settings}</div>}
      {line === null ? null : (
        <p className={styles.line} data-tone={line.tone} role={line.tone === "trouble" ? "alert" : "status"} data-testid="bar-line">
          {line.text}
        </p>
      )}
      {/* Last, so Tab comes to it after the settings; it stands in the tiles' row. */}
      <IconButton className={styles.close} label={t("preview:bar.close")} icon={<IconClose />} onClick={onClose} data-testid="bar-close" />
    </div>
  );
}

/** Another program is in front: the pictures are one press away, by name. */
function SmallBar({ line }: { line: string | null }) {
  const { t } = useTranslation();
  const ref = useFit();
  const from = useRef<{ x: number; y: number } | null>(null);

  // A press opens it and a drag moves it, so the drag starts once the pointer has gone somewhere.
  const move = (event: PointerEvent<HTMLElement>) => {
    if (from.current === null || event.buttons !== 1) return;
    if (Math.hypot(event.clientX - from.current.x, event.clientY - from.current.y) < DRAG_STARTS_PX) return;
    from.current = null;
    const drag: Promise<unknown> = detectPlatform() === "macos" ? startWindowDrag() : dragCurrentWindow();
    drag.catch((error: unknown) => console.error("[LumaSync] the bar could not be dragged:", error));
  };

  return (
    <div ref={ref} className={styles.small}>
      <button
        type="button"
        className={styles.open}
        onPointerDown={(event) => {
          from.current = event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
        }}
        onPointerMove={move}
        onClick={() => void expandPreviewBar()}
        data-testid="bar-small"
      >
        <span className={styles.stills} aria-hidden>
          <PictureSwatch kind="spiral" className={styles.still} />
          <PictureSwatch kind="sunset" className={styles.still} />
          <PictureSwatch kind="colorFields" className={styles.still} />
        </span>
        <span className={styles.word} data-tone={line === null ? undefined : "trouble"}>
          {line ?? t("preview:bar.pictures")}
        </span>
        <IconChevronDown />
      </button>
    </div>
  );
}
