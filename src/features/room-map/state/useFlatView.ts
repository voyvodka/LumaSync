import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { CameraCommand } from "@/features/room-view/ui/RoomView3D";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import { type FitInsets, type FlatView, wholeRoom, zoomedAt } from "../model/flatRoom";

const ZOOM_STEP = 1.25;
/** An arrow's step across the view, on screen: one in metres would crawl far out and fly close in. */
const PAN_PX = 32;
const PAN_FAR_PX = 160;

interface Seen {
  room: string;
  view: FlatView;
  /** The whole room as it was fitted, and so fitted again as the window grows. */
  whole: boolean;
}
/** Kept for the session, so another page and back finds the picture as it was left. */
let session: Seen | null = null;
export function __resetFlatViewForTests(): void {
  session = null;
}

/** Where the flat picture lies in `hostRef`, answering the corner's buttons and the arrows as the 3D camera does. */
export function useFlatView(hostRef: RefObject<HTMLElement | null>, config: RoomMapConfig, insets: FitInsets, command: CameraCommand | undefined, previewing = false) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [seen, setSeen] = useState<Seen | null>(null);
  const left = useRef(new Map<string, Seen>());
  const { widthMeters, depthMeters } = config.dimensions;
  const { top, bottom, left: from, right } = insets;
  const room = `${widthMeters}x${depthMeters}`;

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const measure = () => setSize((was) => (was.width === host.clientWidth && was.height === host.clientHeight ? was : { width: host.clientWidth, height: host.clientHeight }));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(host);
    return () => watch.disconnect();
  }, [hostRef]);

  const fit = useCallback((): Seen => ({ room, whole: true, view: wholeRoom(size, { top, bottom, left: from, right }, { widthMeters, depthMeters, heightMeters: 0 }) }), [room, size, top, bottom, from, right, widthMeters, depthMeters]);
  const shown = useRef(seen);
  shown.current = seen;
  /** The room a template stands in the place of, and how it was being seen. */
  const before = useRef<{ of: RoomMapConfig; seen: Seen | null } | null>(null);
  const now = useRef(config);
  now.current = config;
  const own = useRef(config);
  // A template is shown whole, and the room it was shown over comes back as it was being seen.
  useLayoutEffect(() => {
    if (size.width === 0) return;
    if (previewing) {
      before.current ??= { of: own.current, seen: shown.current };
      setSeen(fit());
      return;
    }
    // The template picked is the room now, whatever its size: it is seen as it was tried.
    const back = before.current?.of === now.current ? before.current.seen : null;
    before.current = null;
    setSeen((was) => {
      const last = back ?? was ?? session;
      if (last && last.room !== room) left.current.set(last.room, last);
      const kept = last?.room === room ? last : left.current.get(room);
      return kept && !kept.whole ? kept : fit();
    });
  }, [fit, room, size, previewing]);
  useLayoutEffect(() => {
    if (!previewing) own.current = config;
  }, [config, previewing]);
  useEffect(() => {
    if (seen) session = seen;
  }, [seen]);

  const change = useCallback((to: (view: FlatView) => FlatView) => setSeen((was) => was && { ...was, whole: false, view: to(was.view) }), []);
  const pan = useCallback((dx: number, dy: number) => change((view) => ({ ...view, x: view.x + dx, y: view.y + dy })), [change]);
  const zoom = useCallback((factor: number, at: { x: number; y: number }) => change((view) => zoomedAt(view, factor, at)), [change]);

  // A command is a press, not a state: the one standing as the picture opens was for the view before.
  const done = useRef(command?.seq);
  useEffect(() => {
    if (!command || command.seq === done.current) return;
    done.current = command.seq;
    const { kind, far } = command;
    const step = far ? PAN_FAR_PX : PAN_PX;
    if (kind === "reset") setSeen(fit());
    else if (kind === "in" || kind === "out") zoom(kind === "in" ? ZOOM_STEP : 1 / ZOOM_STEP, { x: size.width / 2, y: top + (size.height - top - bottom) / 2 });
    // The arrows move the eye, not the room.
    else pan(kind === "left" ? step : kind === "right" ? -step : 0, kind === "up" ? step : kind === "down" ? -step : 0);
  }, [command, fit, zoom, pan, size, top, bottom]);

  return { view: seen?.view ?? null, pan, zoom };
}
