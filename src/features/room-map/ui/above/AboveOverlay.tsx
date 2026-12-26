import { type ComponentProps, type CSSProperties, memo, type ReactNode, useCallback, useContext, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import { toneCss } from "@/features/room-view/model/furnitureModel";
import { hexCss } from "@/features/room-view/model/roomMood";
import { screenReach, turnedAbout } from "@/features/room-view/model/screenFrame";
import type { AboveFrame, AboveHeld } from "@/features/room-view/ui/aboveView";
import { FURNITURE_TONES, resolveScreenRotation, type RoomCorner, type RoomMapConfig } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";
import { formatNumber } from "@/shared/lib/formatNumber";

import { CHIP_PX, frameMarks, heightBefore, type LabelBox, nameLine, placeGap, placeHeights, placeScreenWord, placeWallName } from "../../model/aboveLabels";
import { type AboveMarks, BEHIND_PX, fannedLights, ringRadius, screenEnds, type StripMark, type UnderMark, type WallMark } from "../../model/aboveMarks";
import { furnitureObjectId, TV_ANCHOR_OBJECT_ID } from "../../model/objectId";
import { pieceGaps } from "../../model/pieceGaps";
import { carried, coveredHalf } from "../../model/pieceGeometry";
import { anchorWallItem } from "../../model/roomStructures";
import { ownsItsAngle } from "../../model/screenTurned";
import { ROOM_MAP_FOOT_PX } from "../dock/dockGeometry";
import { WordsFloorContext } from "../objects/selectionLayer";
import { polePoints } from "../../model/stripWrap";
import { type AboveFeed, useAboveFrame } from "../../state/useAboveFrame";
import { AboveGrid, AboveHouse, DoorMark, Outlined, WallBar } from "./AboveHouse";
import styles from "./AboveOverlay.module.css";
import { type Passing, passPress, toRoom } from "./passPress";

/** The words are set in one face and size: near enough to keep them off one another. */
const CHAR_PX = 6.3;
const textWidth = (text: string) => Math.ceil(text.length * CHAR_PX) + 14;
const SAME_HEIGHT_M = 0.005;
/** One for them all: a dark frame's own colour was lost on its dark edge. */
const PICTURE = toneCss(FURNITURE_TONES.OAK);
/** The squares a strip is shaped by, as 3D draws them. */
const SQUARE_PX = 13;
const HOLLOW_PX = 9;
/** A zone of a lamp, on the line through them. */
const ZONE_PX = 3;
const linePath = (points: readonly RoomCorner[], scale: number) => points.map(({ x, y }, i) => `${i ? "L" : "M"}${x * scale} ${y * scale}`).join("");

export interface AboveMarksProps {
  config: RoomMapConfig;
  corners: readonly RoomCorner[];
  marks: AboveMarks;
  /** The strip a square has in the hand, marked as it goes. */
  markStrip: (strip: NonNullable<AboveFrame["strip"]>) => StripMark;
  /** The running mode's colours, for the screen's own strip. */
  stops: readonly number[];
  /** Everything picked, one alone or a group: the room itself marks the pieces, and these are drawn over it. */
  picked: ReadonlySet<string>;
  /** The zone being edited: its lights are ringed in its colour. */
  zone: { id: string; colour: string } | null;
  /** Lights the bridge no longer has. */
  lost: ReadonlySet<string>;
  /** Strips that are not there to be lit, each with its word: said beside it, picked or not. */
  away: ReadonlyMap<string, string>;
  grid: { step: number; stroke: number } | null;
  /** What stands round the picked piece, at so many pixels a metre. */
  children?: (scale: number, held: AboveHeld | null, shaping: boolean) => ReactNode;
}

const NO_SQUARES: AboveFrame["squares"] = [];

export interface AboveOverlayProps extends AboveMarksProps, Passing {
  feed: AboveFeed;
  /** A right-click on one of the marks that take the pointer. */
  onMenu: (clientX: number, clientY: number) => void;
  /** Space is held: a drag moves the view, from a mark as well. */
  panning: boolean;
}

/** The marks that take the pointer are over the room and not in it: a wheel turned there is the room's. */
function passWheel(layer: HTMLDivElement) {
  const turned = (event: WheelEvent) => {
    // Else a pinch zooms the window.
    event.preventDefault();
    // One in the hand is measured at the zoom it was taken at.
    if (event.buttons) return;
    toRoom(event, () => new WheelEvent("wheel", event));
  };
  layer.addEventListener("wheel", turned, { passive: false });
  return () => layer.removeEventListener("wheel", turned);
}

/** What the room from straight above does not show by itself, drawn over it as the view says where it lies. */
export function AboveOverlay({ feed, onMenu, panning, under, onPassed, ...rest }: AboveOverlayProps) {
  const passing = useRef<Passing>({});
  passing.current = { under, onPassed };
  const pass = useCallback((layer: HTMLDivElement) => {
    const stop = [passWheel(layer), passPress(layer, () => passing.current)];
    return () => stop.forEach((each) => each());
  }, []);
  const frame = useAboveFrame(feed);
  // Held, R turns the map at once and the room a few times a second: drawn by the map, the numbers ran ahead of their
  // lamps. So the marks are those of the map the room was last drawn from.
  const byMap = useRef(new WeakMap<RoomMapConfig, typeof rest>());
  byMap.current.set(rest.config, rest);
  const marks = (frame?.drawn && byMap.current.get(frame.drawn)) || rest;
  const menu = (event: { preventDefault: () => void; clientX: number; clientY: number }) => {
    event.preventDefault();
    onMenu(event.clientX, event.clientY);
  };
  return frame && <AboveLayer frame={frame} layer={{ ref: pass, onContextMenu: menu, "data-panning": panning || undefined }} {...marks} />;
}

export function AboveLayer({ frame, layer, ...rest }: AboveMarksProps & { frame: AboveFrame; layer?: Pick<ComponentProps<"div">, "ref" | "onContextMenu"> & { "data-panning"?: boolean } }) {
  const { pxPerMetre, held, strip, squares } = frame;
  const floor = frame.height === undefined ? Number.POSITIVE_INFINITY : frame.height - ROOM_MAP_FOOT_PX - Math.round(frame.y);
  const { left, top, width, moved } = placeWord({ ...rest, held }, pxPerMetre, floor) ?? {};
  // The same box while its numbers are: the floor goes with the view, and the marks are drawn again only where the word goes elsewhere.
  const word = useMemo(() => (left === undefined || top === undefined || width === undefined ? null : { left, top, width, height: CHIP_PX, moved }), [left, top, width, moved]);
  return (
    <div className={styles.overlay} data-testid="room-above" {...layer}>
      <div className={styles.plan} style={{ transform: `translate(${Math.round(frame.x)}px, ${Math.round(frame.y)}px)` }}>
        {/* By context: it changes as the view is moved, which draws none of the marks again. */}
        <WordsFloorContext.Provider value={floor}>
          <Marks scale={pxPerMetre} word={word} held={held} strip={strip} squares={squares.length > 0 ? squares : NO_SQUARES} {...rest} />
        </WordsFloorContext.Provider>
      </div>
    </div>
  );
}

/** Apart from where the plan lies, so moving the view about draws none of it again. */
const Marks = memo(function Marks({
  scale,
  word: placedWord,
  held,
  strip: shaping,
  squares,
  config,
  corners,
  marks,
  markStrip,
  stops,
  picked,
  zone,
  lost,
  away,
  grid,
  children,
}: AboveMarksProps & Pick<AboveFrame, "held" | "strip" | "squares"> & { scale: number; word: PlacedWord | null }) {
  const { t } = useTranslation();
  /** What is in the hand is drawn where the hand has it, and what goes with it there too. */
  const moved = (id: string, desk = id): string | undefined => {
    if (!held || !(held.ids.includes(id) || held.ids.includes(desk))) return undefined;
    const [x, y] = [held.pivot.x * scale, held.pivot.y * scale];
    return `translate(${held.dx * scale}px, ${held.dy * scale}px) translate(${x}px, ${y}px) rotate(${held.turn}deg) translate(${-x}px, ${-y}px)`;
  };
  /** The screen's own strip goes with the screen, which can turn further than its desk. */
  const movedStrip = ({ id, behind }: Pick<StripMark, "id" | "behind">): string | undefined => {
    if (!behind || !held?.ids.includes(TV_ANCHOR_OBJECT_ID)) return moved(id);
    const at = screenOf(marks);
    const [x, y] = [at.x * scale, at.y * scale];
    const further = (held.screenTurn ?? held.turn) - held.turn;
    return `${moved(TV_ANCHOR_OBJECT_ID)} translate(${x}px, ${y}px) rotate(${further}deg) translate(${-x}px, ${-y}px)`;
  };
  /** A picture the window or the door in the hand goes over, where it would hang. */
  const sentAside = (mark: WallMark): WallMark => {
    const spot = held?.pictures?.get(mark.item.id);
    const on = spot && anchorWallItem({ ...mark.item, ...spot }, config);
    return on ? { ...mark, on } : mark;
  };
  const shaped = shaping && markStrip(shaping);
  const strips = marks.strips.map((strip) => (shaped?.id === strip.id ? shaped : strip));
  /** A run turned with its desk has its height beside it as it lies now, the words level as ever. */
  const turnedRun = (strip: StripMark): StripMark => {
    if (!held || held.turn === 0 || strip.behind || !held.ids.includes(strip.id)) return strip;
    const [c, s] = [Math.cos((held.turn * Math.PI) / 180), Math.sin((held.turn * Math.PI) / 180)];
    const { x: px, y: py } = held.pivot;
    return { ...strip, outward: null, points: strip.points.map(({ x, y }) => ({ x: px + (x - px) * c - (y - py) * s, y: py + (x - px) * s + (y - py) * c })) };
  };
  const heights = strips
    .filter((strip) => !strip.behind)
    .map((lying) => {
      const strip = turnedRun(lying);
      const word = away.get(strip.id);
      const low = formatNumber(strip.low, strip.low < SAME_HEIGHT_M ? 0 : 2);
      const text = strip.high - strip.low < SAME_HEIGHT_M ? `↕ ${low} m` : `↕ ${low} – ${formatNumber(strip.high, 2)} m`;
      const said = word ? `${text} · ${word}` : text;
      return { ...strip, text: said, width: textWidth(said) };
    });
  // The screen's own has no height of its own to say, only that it is not there to be lit.
  const own = strips.find((strip) => strip.behind && away.has(strip.id));
  const screenWord = own && placedWord;
  const places = placeHeights(heights, scale, screenWord ? [screenWord] : []);
  const fans = fannedLights(marks.lights, scale);
  const front = corners.flatMap((a, i) => (a.y === 0 && corners[(i + 1) % corners.length]!.y === 0 ? [[a.x, corners[(i + 1) % corners.length]!.x].sort((p, q) => p - q)] : []))[0];
  const wallName = t("roomMap:frontWall");
  const nameTop = -0.1 * scale - 18;
  const ring = ringRadius(scale);

  return (
    <>
      <svg className={styles.drawing} width={1} height={1} aria-hidden="true">
        {grid && <AboveGrid corners={corners} dimensions={config.dimensions} step={grid.step} stroke={grid.stroke} scale={scale} />}
        <AboveHouse config={config} scale={scale} />
        {marks.windows.map((mark) => (
          <g key={mark.id} data-above={mark.id} style={{ transform: moved(mark.id) }}>
            <WallBar mark={mark} scale={scale} colour={null} picked={picked.has(mark.id)} />
          </g>
        ))}
        {marks.doors.map(
          ({ id, item, on }) =>
            item.kind === "door" && (
              <g key={id} data-above={id} style={{ transform: moved(id) }}>
                <DoorMark door={item} on={on} scale={scale} picked={picked.has(id)} />
              </g>
            ),
        )}
        {marks.under.map((mark) => (
          <g key={mark.id} data-above={mark.id} style={{ transform: moved(mark.id, mark.desk) }}>
            <Outlined d={boxPath(mark, scale)} dashed />
          </g>
        ))}
        {marks.pictures.map((mark) => (
          <g key={mark.id} data-above={mark.id} style={{ transform: moved(mark.id) }}>
            <WallBar mark={sentAside(mark)} scale={scale} colour={PICTURE} picked={picked.has(mark.id)} />
          </g>
        ))}
        {strips.map((mark) => (
          <g key={mark.id} data-above={mark.id} style={{ transform: movedStrip(mark) }}>
            <Tape mark={mark} scale={scale} screen={marks.screen} stops={stops} picked={picked.has(mark.id)} />
          </g>
        ))}
        {!held &&
          squares.map((square, i) => {
            const px = (square.hollow ? HOLLOW_PX : SQUARE_PX) + (square.near ? 3 : 0);
            return (
              <rect
                key={i}
                data-square={square.hollow ? "leg" : "point"}
                data-picked={square.picked || undefined}
                className={styles.square}
                x={square.x * scale - px / 2}
                y={square.y * scale - px / 2}
                width={px}
                height={px}
              />
            );
          })}
        {marks.lights.map(
          ({ id, run }) =>
            run && (
              <g key={id} data-above={id} data-run="" style={{ transform: moved(id) }}>
                <Outlined d={linePath(run, scale)} />
                {run.map(({ x, y }, i) => (
                  <circle key={i} cx={x * scale} cy={y * scale} r={ZONE_PX} className={styles.zone} />
                ))}
              </g>
            ),
        )}
        {marks.lights.map(
          (light) =>
            light.overhead && (
              <g key={light.id} data-above={light.id} data-ring="" style={{ transform: moved(light.id) }}>
                <circle cx={light.x * scale} cy={light.y * scale} r={ring} className={styles.under} strokeWidth={3.5} />
                <circle cx={light.x * scale} cy={light.y * scale} r={ring} className={cx(styles.line, styles.dashed)} strokeWidth={1.5} />
              </g>
            ),
        )}
        {[...fans].map(([id, { dx, dy }]) => {
          // A thread back to the spot they share.
          const light = marks.lights.find((l) => l.id === id)!;
          return held?.ids.includes(id) ? null : <Outlined key={id} d={`M${light.x * scale} ${light.y * scale}l${dx} ${dy}`} width={1} />;
        })}
      </svg>
      {front && (
        <span className={styles.wallName} aria-hidden="true" data-testid="above-wall-name" style={{ left: placeWallName(front[0]! * scale, front[1]! * scale, textWidth(wallName) - 14, nameTop, [...places.values(), ...(screenWord ? [screenWord] : [])]), top: nameTop }}>
          {wallName}
        </span>
      )}
      {heights.map((strip) => {
        const { id, text } = strip;
        const at = places.get(id)!;
        const by = !held || !held.ids.includes(id) ? undefined : `translate(${held.dx * scale}px, ${held.dy * scale}px)`;
        return (
          <Height key={id} id={id} left={at.left} top={at.top} before={heightBefore(strip, scale)} transform={by}>
            {text}
          </Height>
        );
      })}
      {own && screenWord && (
        <span className={cx(styles.chip, styles.over)} aria-hidden="true" data-above-height={own.id} style={{ left: screenWord.left, top: screenWord.top, transform: screenWord.moved }}>
          {away.get(own.id)!}
        </span>
      )}
      {marks.lights.map((light) => {
        if (light.number === null) return null;
        const fan = fans.get(light.id);
        const inZone = zone !== null && light.zoneIds.includes(zone.id);
        return (
          <span
            key={light.id}
            className={styles.number}
            aria-hidden="true"
            data-above={light.id}
            data-picked={picked.has(light.id) || undefined}
            data-in-zone={inZone || undefined}
            data-lost={lost.has(light.id) || undefined}
            style={{ left: light.x * scale + (fan?.dx ?? 0), top: light.y * scale + (fan?.dy ?? 0), transform: moved(light.id), ...(inZone && ({ "--zone": zone.colour } as CSSProperties)) }}
          >
            {light.number}
          </span>
        );
      })}
      {children?.(scale, held, shaping !== null)}
    </>
  );
});

/** The screen as it is marked, or as its own strip lies. */
function screenOf({ screen, strips }: Pick<AboveMarks, "screen" | "strips">): NonNullable<AboveMarks["screen"]> {
  const own = strips.find((strip) => strip.behind)?.points ?? [{ x: 0, y: 0 }];
  const [a, b] = [own[0]!, own[own.length - 1]!];
  return screen ?? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, width: Math.abs(b.x - a.x) };
}

/** A word, and how far it goes from there with what is in the hand. */
type PlacedWord = LabelBox & { moved: string | undefined };

/** The word of the screen's own strip, clear of all that stands round the one picked piece as the hand has it: its name and
 *  its distances, the handles of a desk under the screen. From where the strip is stored, and moved with it after. */
function placeWord({ marks, held, picked, config, away }: Pick<AboveMarksProps, "marks" | "picked" | "config" | "away"> & { held: AboveHeld | null }, scale: number, floor: number): PlacedWord | null {
  const own = marks.strips.find((strip) => strip.behind && away.has(strip.id));
  if (!own) return null;
  const at = screenOf(marks);
  // Its desk turned, the screen stands elsewhere round that one's middle.
  const by = held?.ids.includes(TV_ANCHOR_OBJECT_ID) ? held : null;
  const there = by ? turnedAbout(by.pivot, by.turn)({ x: at.x, y: at.y }) : at;
  const [dx, dy] = [(by ? there.x + by.dx - at.x : 0) * scale, (by ? there.y + by.dy - at.y : 0) * scale];
  const covers = screenReach(at.width, (marks.screen?.turn ?? 0) + (by ? (by.screenTurn ?? by.turn) : 0));
  const screen = { x: at.x * scale + dx, y: at.y * scale + dy, width: 2 * covers.x * scale, tall: 2 * covers.y * scale };
  const word = textWidth(away.get(own.id)!);
  const [alone] = picked.size === 1 ? picked : [];
  const piece = config.furniture.find((f) => furnitureObjectId(f.id) === alone);
  const tv = alone === TV_ANCHOR_OBJECT_ID ? config.tvAnchor : undefined;
  const taken: LabelBox[] = [];
  if (piece ?? tv) {
    const { x, y, width: w, height: h } = (piece ?? tv)!;
    const box = carried({ x, y, w, h, r: piece ? (piece.rotation ?? 0) : resolveScreenRotation(tv!) }, held?.ids.includes(alone!) ? held : null);
    const middle = { x: (box.x + w / 2) * scale, y: (box.y + h / 2) * scale };
    const knob = piece !== undefined || ownsItsAngle(config);
    // The screen's frame is drawn where the room has it, which on a desk is not where it is stored.
    const framed = piece ? middle : { x: screen.x, y: screen.y };
    const named = { cy: framed.y, halfY: coveredHalf(box).hy * scale, knob: knob ? { half: (h / 2) * scale, turn: box.r } : null };
    taken.push(nameLine(named, floor, middle.x, 2 * (w * scale + word)), ...pieceGaps(config, alone!, box).map((gap) => placeGap(gap, box, scale, floor, { screen: !piece, knob })));
    if (knob) taken.push(...frameMarks({ ...framed, width: w * scale, height: h * scale, turn: box.r }));
  } else if (alone === own.id) taken.push({ left: screen.x - screen.width / 2, top: screen.y, width: screen.width, height: 2 * CHIP_PX });
  const box = placeScreenWord(screen, word, taken, floor);
  return { ...box, left: box.left - dx, top: box.top - dy, moved: by ? `translate(${dx}px, ${dy}px)` : undefined };
}

function Height({ id, left, top, before, transform, children }: { id: string; left: number; top: number; before: number; transform: string | undefined; children: string }) {
  const past = top + CHIP_PX > useContext(WordsFloorContext);
  return (
    <span className={styles.chip} aria-hidden="true" data-above-height={id} style={{ left, top: past ? before : top, transform }}>
      {children}
    </span>
  );
}

function boxPath({ x, y, width, depth, rotation }: UnderMark, scale: number): string {
  const [c, s] = [Math.cos((rotation * Math.PI) / 180), Math.sin((rotation * Math.PI) / 180)];
  const corner = (sx: number, sy: number) => {
    const [dx, dy] = [(sx * width) / 2, (sy * depth) / 2];
    return `${(x + dx * c - dy * s) * scale} ${(y + dx * s + dy * c) * scale}`;
  };
  return `M${corner(-1, -1)}L${corner(1, -1)}L${corner(1, 1)}L${corner(-1, 1)}Z`;
}

/** A strip six pixels wide whatever the zoom: at its own centimetre it was all but gone. */
function Tape({ mark, scale, screen, stops, picked }: { mark: StripMark; scale: number; screen: AboveMarks["screen"]; stops: readonly number[]; picked: boolean }) {
  if (mark.pole) return <polygon points={polePoints(mark.pole, scale, 3 / scale)} className={cx(styles.pole, picked && styles.picked)} strokeWidth={4} />;
  const behind = mark.behind && screen;
  const points = behind
    ? screenEnds(screen, BEHIND_PX / scale).map(({ x, y }) => ({ x: x * scale, y: y * scale }))
    : mark.points.map((p) => ({ x: p.x * scale, y: p.y * scale }));
  const line = points.length === 1 ? `M${points[0]!.x} ${points[0]!.y}h0.01` : points.map((p, i) => `${i ? "L" : "M"}${p.x} ${p.y}`).join("");
  const colours = `above-stops-${mark.id}`;
  return (
    <g strokeLinecap="round" strokeLinejoin="round">
      {behind && (
        <linearGradient id={colours} gradientUnits="userSpaceOnUse" x1={points[0]!.x} x2={points[1]!.x} {...(screen.turn && { y1: points[0]!.y, y2: points[1]!.y })}>
          {stops.map((stop, i) => (
            <stop key={i} offset={stops.length > 1 ? i / (stops.length - 1) : 0} stopColor={hexCss(stop)} />
          ))}
        </linearGradient>
      )}
      <path d={line} className={cx(styles.edge, picked && styles.picked)} strokeWidth={picked ? 10 : 8.5} />
      <path d={line} className={styles.tape} strokeWidth={5.5} style={behind ? { stroke: `url("#${CSS.escape(colours)}")` } : undefined} />
      <path d={line} className={styles.leds} strokeWidth={1.75} />
    </g>
  );
}
