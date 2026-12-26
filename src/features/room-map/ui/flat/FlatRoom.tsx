import { type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { usePreference } from "@/features/persistence/preferences";
import { type FurnitureModel, furnitureColours } from "@/features/room-view/model/furnitureModel";
import { ridersOf } from "@/features/room-view/model/riders";
import type { ScreenHold } from "@/features/room-view/model/screenHold";
import { zoneAtFloor } from "@/features/room-view/model/zoneGesture";
import { draggedFrom } from "@/features/room-view/model/carryIntent";
import type { AboveFrame, Aimed } from "@/features/room-view/ui/aboveView";
import type { StandingSpot } from "@/features/room-view/ui/standingSpot";
import type { CameraCommand, CardTarget, DropGhost, GroupMembers, MoveGroup, MovePiece } from "@/features/room-view/ui/RoomView3D";
import type { ShapedStrip } from "@/features/room-view/ui/stripShaping";
import { type RoomCorner, type RoomMapConfig, stripPath } from "@/shared/contracts/roomMap";

import { aimAt, type AboveMarks } from "../../model/aboveMarks";
import { type FitInsets, landsBy, metOnTheWay, movesFlat, pieceAt, piecesByHeight } from "../../model/flatRoom";
import { flatSpot } from "../../model/flatSpot";
import { groupStep } from "../../model/groupMove";
import { middleOf } from "../../model/carryLanding";
import type { Aside } from "../../model/makeWay";
import { lampsOn } from "../../model/lightSeat";
import { furnitureObjectId, hueChannelObjectId, parseObjectId } from "../../model/objectId";
import type { SnapGuide, SnapHold } from "../../model/snapGeometry";
import { wheelGesture } from "../../model/wheelGesture";
import type { ZoneMarks } from "../../model/zoneMarks";
import { useFlatView } from "../../state/useFlatView";
import overlay from "../above/AboveOverlay.module.css";
import { IS_MAC } from "../keyCaps";
import { pastSlop, useEscapeCancels } from "../objects/dragIntent";
import { FurnitureGlyph } from "../objects/FurnitureGlyph";
import { FlatPicture } from "./FlatPicture";
import styles from "./FlatRoom.module.css";

/** The page's keys are its own here: the arrows, Delete and R act on what is picked, from a light's button too. */
export const FLAT_ROOM_ATTR = "data-flat-room";

export interface FlatRoomProps {
  config: RoomMapConfig;
  corners: readonly RoomCorner[];
  models: ReadonlyMap<string, FurnitureModel>;
  hold: ScreenHold | null;
  marks: AboveMarks;
  zones: ZoneMarks | null;
  /** What each object is called, as the objects list has it. */
  nameOf: (objectId: string) => string;
  /** Lights the bridge no longer has. */
  lost: ReadonlySet<string>;
  label: string;
  selectedId: string | null;
  group: GroupMembers | null;
  /** The strip whose points the keys go along. */
  shaped: ShapedStrip | null;
  /** Metres between the lines of the grid; 0 while it is not drawn. */
  gridStep: number;
  insets: FitInsets;
  /** `config` is a template tried in the room's place. */
  previewing?: boolean;
  /** Space is held: a drag moves the picture. */
  panning: boolean;
  command?: CameraCommand;
  canCarry: (objectId: string) => boolean;
  onPick: (objectId: string | null, additive?: boolean) => void;
  /** A light picked by its button, which keeps the keys. */
  onChoose: (objectId: string, additive: boolean) => void;
  onPickZone: (zoneId: string) => void;
  onHover: (objectId: string | null, clientX: number, clientY: number) => void;
  onMenu: (objectId: string, clientX: number, clientY: number) => void;
  onMovePiece: MovePiece;
  onMoveGroup: MoveGroup;
  onBox: (box: { x0: number; y0: number; x1: number; y1: number }, additive: boolean) => void;
  /** Where what is picked stands, for the height stick beside it; null while it is in the hand. */
  onSpot: (spot: StandingSpot | null) => void;
  dropRef: RefObject<CardTarget | null>;
  /** The marks over the picture, the ones the view from above has. */
  children: (frame: AboveFrame) => ReactNode;
}

interface Press {
  clientX: number;
  clientY: number;
  at: RoomCorner;
  additive: boolean;
  /** What is under it, and whether that moves. */
  id: string | null;
  kind: "piece" | "box" | "view" | "still";
  /** The button that opens the menu, let go where it was pressed. */
  aside: boolean;
  moved: boolean;
  last: { x: number; y: number };
}

interface Held {
  id: string;
  ids: ReadonlySet<string>;
  riders: readonly string[];
  dx: number;
  dy: number;
  /** Of one gone round a corner of the room to the next wall, in degrees. */
  turn: number;
  guides: readonly SnapGuide[];
  /** Where the pictures it goes over would hang. */
  aside?: Aside;
}

const MODIFIERS: ReadonlySet<string> = new Set(["Alt", "Control", "Meta", "Shift"]);

const boxOf = (a: RoomCorner, b: RoomCorner) => ({ x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) });

/** The room as a flat picture, where no 3D can be drawn and for high contrast colours: pieces, lights, windows,
 *  doors and pictures move, and nothing else ever does. It is no second plan: what it leaves out has the cards, the room's panel and the keys. */
export function FlatRoom(props: FlatRoomProps) {
  const { config, corners, models, hold, marks, zones, nameOf, lost, label, selectedId, group, shaped, gridStep, insets, previewing, panning, command, dropRef, onSpot, children } = props;
  const { t } = useTranslation();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const { view, pan, zoom } = useFlatView(hostRef, config, insets, command, previewing);
  const snaps = usePreference("roomMapSnapToObjects");
  const pieces = useMemo(() => piecesByHeight(config.furniture, models), [config.furniture, models]);
  const press = useRef<Press | null>(null);
  const guide = useRef<SnapHold>({});
  const [held, setHeldNow] = useState<Held | null>(null);
  const heldRef = useRef<Held | null>(null);
  const setHeld = (next: Held | null) => {
    heldRef.current = next;
    setHeldNow(next);
  };
  const [box, setBox] = useState<ReturnType<typeof boxOf> | null>(null);
  const [cursor, setCursor] = useState("");
  const { widthMeters, depthMeters } = config.dimensions;

  /** A point of the page on the plan, in metres. */
  const planAt = (clientX: number, clientY: number): RoomCorner | null => {
    const host = hostRef.current?.getBoundingClientRect();
    return host && view ? { x: (clientX - host.left - view.x) / view.scale, y: (clientY - host.top - view.y) / view.scale } : null;
  };
  /** As from above: a mark, else the piece there. */
  const pickAt = (at: RoomCorner): Aimed | null => {
    const aimed = view && aimAt(marks, at, view.scale);
    if (aimed && !aimed.under) return aimed;
    const piece = pieceAt(pieces, at);
    return piece ? { id: furnitureObjectId(piece.id) } : aimed;
  };
  const carries = (id: string): boolean => movesFlat(id) && (group?.has(id) ? group.get(id) === true : props.canCarry(id));

  const cancel = () => {
    press.current = null;
    guide.current = {};
    setHeld(null);
    setBox(null);
    setCursor("");
  };
  useEscapeCancels(() => press.current?.moved === true && press.current.kind !== "view", cancel);
  // With a piece in the hand the other keys wait: one that turned or stepped it wrote its own change under the drag.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!heldRef.current || event.key === "Escape" || MODIFIERS.has(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const carry = (p: Press, at: RoomCorner, free: boolean) => {
    const id = p.id!;
    const movers = group?.has(id) ? new Set([...group].flatMap(([member, moves]) => (moves ? [member] : []))) : new Set([id]);
    const riders = ridersOf(config, movers, models);
    const ids = new Set([...movers, ...riders, ...lampsOn(config, new Set([...movers, ...riders]), models).map((lamp) => hueChannelObjectId(lamp.channelIndex))]);
    const raw = { dx: at.x - p.at.x, dy: at.y - p.at.y };
    const met = free || !snaps ? { ...raw, guides: [], hold: {} } : metOnTheWay(config, id, raw, { scale: view!.scale, grid: gridStep, hold: guide.current, own: ids });
    guide.current = met.hold;
    const by = movers.size > 1 ? groupStep(config, ids, null, met.dx, met.dy) : landsBy(config, id, met, riders, p.at, heldRef.current?.aside);
    setHeld({ id, ids, riders, turn: 0, ...by, guides: met.guides });
  };

  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    const at = planAt(event.clientX, event.clientY);
    if (press.current || !at) return;
    const aside = event.button === 2 || (IS_MAC && event.button === 0 && event.ctrlKey);
    const hand = aside || event.button === 1 || panning;
    const aimed = hand && !aside ? null : pickAt(at);
    const id = aimed?.id ?? null;
    const taken = draggedFrom(aimed, selectedId);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    props.onHover(null, 0, 0);
    press.current = {
      clientX: event.clientX,
      clientY: event.clientY,
      last: { x: event.clientX, y: event.clientY },
      at,
      additive: event.shiftKey,
      id,
      aside,
      kind: hand ? "view" : taken === null ? "box" : carries(taken) ? "piece" : "still",
      moved: false,
    };
  };

  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const at = planAt(event.clientX, event.clientY);
    if (!at) return;
    const p = press.current;
    if (!p) {
      const aimed = pickAt(at);
      const taken = draggedFrom(aimed, selectedId);
      props.onHover(aimed?.id ?? null, event.clientX, event.clientY);
      setCursor(panning || (taken && carries(taken)) ? "grab" : "");
      return;
    }
    if (!p.moved && !pastSlop(p.clientX, p.clientY, event.clientX, event.clientY)) return;
    if (!p.moved) {
      p.moved = true;
      if (p.kind === "piece" && p.id !== selectedId && !group?.has(p.id!)) props.onPick(p.id);
      setCursor(p.kind === "box" || p.kind === "still" ? "" : "grabbing");
    }
    if (p.kind === "view") {
      pan(event.clientX - p.last.x, event.clientY - p.last.y);
      p.last = { x: event.clientX, y: event.clientY };
    } else if (p.kind === "box") setBox(boxOf(p.at, at));
    else if (p.kind === "piece") carry(p, at, event.altKey);
  };

  const up = (event: ReactPointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p) return;
    const landed = heldRef.current;
    const at = planAt(event.clientX, event.clientY) ?? p.at;
    cancel();
    if (!p.moved) {
      if (p.aside) {
        if (p.id) props.onMenu(p.id, event.clientX, event.clientY);
        return;
      }
      if (p.kind === "view") return;
      const zoneId = p.id === null ? zoneAtFloor(p.at, config.zones, zones, config.dimensions) : null;
      if (zoneId) props.onPickZone(zoneId);
      else props.onPick(p.id, p.id !== null && p.additive);
      return;
    }
    if (p.kind === "box") props.onBox(boxOf(p.at, at), p.additive);
    if (!landed || !p.id) return;
    if (group?.has(p.id)) {
      props.onMoveGroup(landed.dx, landed.dy, landed.riders);
      return;
    }
    const from = middleOf(config, p.id);
    if (!from) return;
    const to = [p.id, from.x + landed.dx - widthMeters / 2, from.y + landed.dy - depthMeters / 2, 0, landed.riders] as const;
    if (landed.aside) props.onMovePiece(...to, undefined, landed.aside);
    else props.onMovePiece(...to);
  };

  // Not React's own wheel, which cannot keep the window from zooming under a pinch.
  const wheel = useRef<(event: WheelEvent) => void>(() => {});
  wheel.current = (event) => {
    event.preventDefault();
    const gesture = wheelGesture(event);
    const host = hostRef.current!.getBoundingClientRect();
    if (gesture === "pan") pan(-event.deltaX, -event.deltaY);
    else zoom(gesture === "pinch" ? Math.exp(-event.deltaY * 0.01) : event.deltaY > 0 ? 1 / 1.1 : 1.1, { x: event.clientX - host.left, y: event.clientY - host.top });
  };
  useEffect(() => {
    const host = hostRef.current;
    const turned = (event: WheelEvent) => wheel.current(event);
    host?.addEventListener("wheel", turned, { passive: false });
    return () => host?.removeEventListener("wheel", turned);
  }, []);

  // A held card is drawn where it would land, as in the 3D room.
  const [ghost, setGhost] = useState<DropGhost | null>(null);
  const planAtRef = useRef(planAt);
  planAtRef.current = planAt;
  useEffect(() => {
    dropRef.current = {
      floorAt(clientX, clientY) {
        const at = planAtRef.current(clientX, clientY);
        return at && { x: at.x - widthMeters / 2, z: at.y - depthMeters / 2 };
      },
      preview: setGhost,
      settle: () => setGhost(null),
    };
    return () => {
      dropRef.current = null;
    };
  }, [dropRef, widthMeters, depthMeters]);

  // Marks and no handles, so only once the keys are on one: before that they would ask to be dragged.
  const squares = useMemo(() => {
    const strip = shaped !== null && shaped.point !== null ? config.usbStrips.find((s) => s.stripId === shaped.stripId) : undefined;
    return strip ? stripPath(strip).map(({ x, y }, i) => ({ x, y, hollow: false, picked: i === shaped!.point, near: false })) : [];
  }, [config.usbStrips, shaped]);
  const frame: AboveFrame | null = view && {
    pxPerMetre: view.scale,
    x: view.x,
    y: view.y,
    height: hostRef.current?.clientHeight,
    held: held && { ids: [...held.ids], dx: held.dx, dy: held.dy, turn: held.turn, pictures: held.aside, pivot: middleOf(config, held.id) ?? { x: 0, y: 0 } },
    strip: null,
    squares,
  };
  // Each time it is drawn, as the 3D view tells it after each frame.
  useLayoutEffect(() => {
    const host = hostRef.current;
    onSpot(view && host && !held ? flatSpot(config, marks, selectedId, zones?.held, view, { width: host.clientWidth, height: host.clientHeight }) : null);
  });
  useEffect(() => () => onSpot(null), [onSpot]);
  const place = (rect: { x: number; y: number; width: number; height: number }): CSSProperties => ({ left: rect.x * view!.scale, top: rect.y * view!.scale, width: rect.width * view!.scale, height: rect.height * view!.scale });
  const mirror = held?.guides.find((g) => g.kind === "mirror" && g.at !== undefined);

  return (
    <div
      ref={hostRef}
      className={styles.room}
      role="group"
      aria-label={label}
      data-testid="room-flat"
      {...{ [FLAT_ROOM_ATTR]: "" }}
      style={{ cursor: cursor || (panning ? "grab" : undefined) }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={cancel}
      onLostPointerCapture={() => press.current && cancel()}
      onPointerLeave={() => !press.current && props.onHover(null, 0, 0)}
      onContextMenu={(event) => event.preventDefault()}
    >
      {view && frame && (
        <>
          <div className={styles.plan} style={{ transform: `translate(${Math.round(view.x)}px, ${Math.round(view.y)}px)` }}>
            <FlatPicture config={config} corners={corners} pieces={pieces} models={models} hold={hold} zones={zones} scale={view.scale} held={held} group={group} />
          </div>
          {children(frame)}
          <div className={styles.plan} style={{ transform: `translate(${Math.round(view.x)}px, ${Math.round(view.y)}px)` }}>
            {held && held.guides.length > 0 && (
              <svg className={styles.picture} width={1} height={1} aria-hidden="true" data-testid="flat-guides">
                {held.guides.map((g) => (
                  <path key={`${g.axis}${g.position}`} className={styles.guide} d={g.axis === "x" ? `M${g.position * view.scale} 0V${depthMeters * view.scale}` : `M0 ${g.position * view.scale}H${widthMeters * view.scale}`} />
                ))}
              </svg>
            )}
            {mirror && (
              <span className={overlay.chip} aria-hidden="true" style={{ left: (mirror.axis === "x" ? mirror.position : mirror.at!) * view.scale + 8, top: (mirror.axis === "x" ? mirror.at! : mirror.position) * view.scale - 30 }}>
                {t("roomMap:alignGuide.symmetric")}
              </span>
            )}
            {box && <div className={styles.box} style={place({ x: box.x0, y: box.y0, width: box.x1 - box.x0, height: box.y1 - box.y0 })} data-testid="flat-box" />}
            {ghost && (
              <div className={styles.ghost} data-refused={ghost.valid ? undefined : ""} data-testid="flat-ghost" aria-hidden="true" style={place(ghost.piece)}>
                {ghost.model ? <FurnitureGlyph model={ghost.model} colours={furnitureColours(ghost.piece, ghost.model)} width={ghost.piece.width} depth={ghost.piece.height} /> : <span className={styles.screen} />}
              </div>
            )}
            {marks.lights.map((light) => {
              const ref = parseObjectId(light.id);
              const name = nameOf(light.id);
              return (
                <button
                  key={light.id}
                  type="button"
                  className={styles.light}
                  style={{ left: light.x * view.scale, top: light.y * view.scale }}
                  aria-pressed={selectedId === light.id || group?.has(light.id) === true}
                  aria-label={lost.has(light.id) ? t("roomMap:hueChannel.ghostLabel", { name }) : light.overhead && ref?.kind === "hue" ? t("roomMap:hueChannel.overheadLabel", { name }) : name}
                  data-light={light.id}
                  onClick={(event) => props.onChoose(light.id, event.shiftKey)}
                />
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
