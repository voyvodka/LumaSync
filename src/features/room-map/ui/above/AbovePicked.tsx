import { type ReactNode, useContext, useState } from "react";
import { useTranslation } from "react-i18next";

import type { FurnitureModel } from "@/features/room-view/model/furnitureModel";
import type { ScreenHold } from "@/features/room-view/model/screenHold";
import type { AboveHeld } from "@/features/room-view/ui/aboveView";
import type { HeldShape } from "@/features/room-view/ui/RoomView3D";
import type { FurniturePlacement, RoomMapConfig, TvAnchorPlacement } from "@/shared/contracts/roomMap";
import { formatNumber } from "@/shared/lib/formatNumber";

import { placeGap } from "../../model/aboveLabels";
import { type AboveMarks, BEHIND_PX, type StripMark, type WallMark } from "../../model/aboveMarks";
import { furnitureObjectId, parseObjectId, TV_ANCHOR_OBJECT_ID } from "../../model/objectId";
import { atGap, type PieceGap, pieceGaps } from "../../model/pieceGaps";
import { fitsSized, pieceStopped } from "../../model/innerStop";
import { carried, type PieceBox, roomBoxOf, slidInside } from "../../model/pieceGeometry";
import { LEAST_SIDE_M, leastSize, SIZE_STEP_M, sizedTo } from "../../model/pieceSizing";
import { DecimalField } from "../DecimalField";
import { SelectionFrame } from "../objects/SelectionFrame";
import { SelectionLayerContext, WordsFloorContext } from "../objects/selectionLayer";
import { usePieceHandles } from "../objects/usePieceHandles";
import overlay from "./AboveOverlay.module.css";
import styles from "./AbovePicked.module.css";

export interface AbovePickedProps {
  config: RoomMapConfig;
  selectedId: string;
  /** What it is called, as the objects list has it. */
  nameOf: (objectId: string) => string;
  /** More to say of a strip: the port it is on. */
  noteOf: (objectId: string) => string | null;
  models: ReadonlyMap<string, FurnitureModel>;
  hold: ScreenHold | null;
  marks: AboveMarks;
  /** Pixels a metre on screen. */
  scale: number;
  held: AboveHeld | null;
  /** A strip while one of its squares is dragged, whose own words stand there. */
  shaping: boolean;
  onHold: (objectId: string, to: HeldShape | null) => void;
  onFurnitureChange: (piece: FurniturePlacement) => void;
  onTvChange: (screen: TvAnchorPlacement) => void;
  /** One of its distances typed: its own corner, where that puts it. */
  onMove: (objectId: string, x: number, y: number, held?: boolean) => void;
  /** Its frame and its name alone: no handles, no distances. */
  plain?: boolean;
}

/** A monitor's panel from above. */
const PANEL_M = 0.06;

const size = (w: number, h: number) => `${formatNumber(w, 2)} × ${formatNumber(h, 2)} m`;

/** The picked piece's name and size, its handles, and how far it is from what is beside it. */
export function AbovePicked(props: AbovePickedProps) {
  const { config, selectedId, nameOf, noteOf, marks, scale, held, shaping } = props;
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const ref = parseObjectId(selectedId);
  const furniture = ref?.kind === "furniture" ? config.furniture.find((f) => f.id === ref.furnitureId) : undefined;
  const wall = [...marks.windows, ...marks.doors, ...marks.pictures].find((mark) => mark.id === selectedId);
  const strip = marks.strips.find((mark) => mark.id === selectedId);
  // In the hand it is on its way: its name goes along with it, but for one on a wall, which jumps from wall to wall.
  const by = held?.ids.includes(selectedId) ? held : null;
  const name = [nameOf(selectedId), noteOf(selectedId)].filter(Boolean).join(" · ");
  return (
    <SelectionLayerContext.Provider value={layer}>
      {furniture && <Furniture key={selectedId} {...props} piece={furniture} name={name} by={by} />}
      {selectedId === TV_ANCHOR_OBJECT_ID && config.tvAnchor && <Screen {...props} screen={config.tvAnchor} name={name} by={by} />}
      {wall && !by && <WallName mark={wall} scale={scale} text={`${name} · ${size(wall.item.width, wall.item.heightMeters)}`} />}
      {strip && !by && !shaping && <StripName mark={strip} screen={marks.screen} scale={scale} text={name} />}
      <div ref={setLayer} className={styles.layer} />
    </SelectionLayerContext.Provider>
  );
}

const inPixels = ({ x, y, w, h, r }: PieceBox, scale: number) => ({ left: x * scale, top: y * scale, width: w * scale, height: h * scale, rotation: r });

function Furniture({ config, piece, name, by, models, scale, onHold, onFurnitureChange, onMove, nameOf, plain }: AbovePickedProps & { piece: FurniturePlacement; name: string; by: AboveHeld | null }) {
  const id = furnitureObjectId(piece.id);
  const model = models.get(piece.id);
  const footprint: PieceBox = { x: piece.x, y: piece.y, w: piece.width, h: piece.height, r: piece.rotation ?? 0 };
  // A monitor is taken by its panel over the middle of its foot, by the two ends of it as the followed one is.
  const inset = model?.kind === "monitor" ? Math.max((piece.height - PANEL_M) / 2, 0) : 0;
  const cut = (box: PieceBox, by: number): PieceBox => ({ ...box, y: box.y + by, h: box.h - 2 * by });
  const stored = cut(footprint, inset);
  const { widthMeters, depthMeters } = config.dimensions;
  const fits = fitsSized(piece, config);
  const { box, held, sizing, turning } = usePieceHandles(stored, {
    pxPerMetre: scale,
    least: !model || inset > 0 ? () => LEAST_SIDE_M : leastSize(piece, model),
    step: inset > 0 ? 0 : SIZE_STEP_M,
    ratio: true,
    fits: (box) => fits(cut(box, -inset)),
    turned: (rotation) => {
      const { x, y } = pieceStopped(piece, slidInside({ ...piece, rotation }, roomBoxOf(config)), config);
      return cut({ ...footprint, x, y, r: rotation }, inset);
    },
    show: (to, turned) => onHold(id, to && { ...heldShape(to, stored, widthMeters, depthMeters), ...(turned && { rides: true }) }),
    done: (to, turned) => onFurnitureChange(turned ? { ...piece, rotation: to.r } : { ...piece, ...sizedTo(cut(to, -inset)) }),
  });
  const at = carried(box, by);
  return (
    <>
      <SelectionFrame {...inPixels(at, scale)} label={`${name} · ${inset > 0 ? `${formatNumber(at.w, 2)} m` : size(at.w, at.h)}`} editable={!plain && !piece.locked && !by} locked={piece.locked === true} zoom={1} {...sizing} {...turning} />
      {!plain && <Gaps config={config} objectId={id} box={cut(at, -inset)} from={piece} scale={scale} still={by !== null || held !== null || piece.locked === true} onMove={onMove} nameOf={nameOf} />}
    </>
  );
}

function Screen({ config, screen, name, by, hold, scale, onHold, onTvChange, onMove, nameOf, plain }: AbovePickedProps & { screen: TvAnchorPlacement; name: string; by: AboveHeld | null }) {
  const { widthMeters, depthMeters } = config.dimensions;
  const stored: PieceBox = { x: screen.x, y: screen.y, w: screen.width, h: screen.height, r: 0 };
  const { box, held, sizing } = usePieceHandles(stored, {
    pxPerMetre: scale,
    least: () => LEAST_SIDE_M,
    step: 0,
    ratio: false,
    fits: fitsSized(screen, config),
    show: (to) => onHold(TV_ANCHOR_OBJECT_ID, to && heldShape(to, stored, widthMeters, depthMeters)),
    done: (to) => onTvChange({ ...screen, x: to.x, y: to.y, width: to.w, height: to.h }),
  });
  // A monitor is drawn at its desk's back, wherever on the desk it is stored.
  const off = hold ? hold.y - (screen.y + screen.height / 2) : 0;
  // Its desk may be turned: it faces the room as it did.
  const at = carried(box, by && { ...by, dx: by.dx + (by.aside?.x ?? 0), dy: by.dy + (by.aside?.y ?? 0), turn: 0 });
  return (
    <>
      <SelectionFrame {...inPixels({ ...at, y: at.y + off }, scale)} label={`${name} · ${formatNumber(at.w, 2)} m`} editable={!plain && !screen.locked && !by} locked={screen.locked === true} zoom={1} {...sizing} />
      {!plain && <Gaps config={config} objectId={TV_ANCHOR_OBJECT_ID} box={at} from={screen} scale={scale} still={by !== null || held !== null || screen.locked === true} onMove={onMove} nameOf={nameOf} />}
    </>
  );
}

const heldShape = (to: PieceBox, was: PieceBox, roomWidth: number, roomDepth: number): HeldShape => ({
  x: to.x + to.w / 2 - roomWidth / 2,
  z: to.y + to.h / 2 - roomDepth / 2,
  turn: ((to.r - was.r) * Math.PI) / 180,
  scaleX: to.w / was.w,
  scaleZ: to.h / was.h,
});

function Gaps({ config, objectId, box, from, scale, still, onMove, nameOf }: { config: RoomMapConfig; objectId: string; box: PieceBox; from: { x: number; y: number }; scale: number; still: boolean } & Pick<AbovePickedProps, "onMove" | "nameOf">) {
  const { t } = useTranslation();
  const gaps = pieceGaps(config, objectId, box);
  const floor = useContext(WordsFloorContext);
  const free = (gap: PieceGap) => {
    const across = gaps.find(({ side }) => side === { left: "right", right: "left", top: "bottom", bottom: "top" }[gap.side]);
    return gap.metres + (across?.metres ?? 0);
  };
  return (
    <>
      <svg className={overlay.drawing} width={1} height={1} aria-hidden="true">
        {gaps.map((gap) => {
          const [a, b] = [gap.from, gap.until].map((p) => ({ x: p.x * scale, y: p.y * scale })) as [{ x: number; y: number }, { x: number; y: number }];
          const level = gap.side === "left" || gap.side === "right";
          const end = (p: { x: number; y: number }) => (level ? `M${p.x} ${p.y - 4}v8` : `M${p.x - 4} ${p.y}h8`);
          return <path key={gap.side} data-gap={gap.side} className={styles.gapLine} d={`M${a.x} ${a.y}L${b.x} ${b.y}${end(b)}`} />;
        })}
      </svg>
      {gaps.map((gap) => {
        const label = gap.to === null ? t("roomMap:above.toWall") : t("roomMap:above.toPiece", { name: nameOf(gap.to) });
        return (
          <span key={gap.side} className={styles.gap} data-gap={gap.side} data-still={still || undefined} data-reach={still ? undefined : "field"} style={placeGap(gap, box, scale, floor, objectId === TV_ANCHOR_OBJECT_ID)}>
            {still ? (
              <span className={styles.gapStill}>{`${formatNumber(gap.metres, 2)} m`}</span>
            ) : (
              <DecimalField
                label={label}
                value={gap.metres}
                unit="m"
                min={0}
                max={free(gap)}
                step={0.01}
                className={styles.gapField}
                testId={`gap-${gap.side}`}
                onCommit={(metres, scrubbed) => {
                  const to = atGap(from, gap, metres);
                  onMove(objectId, to.x, to.y, scrubbed);
                }}
              />
            )}
          </span>
        );
      })}
    </>
  );
}

function Name({ left, top, away, children }: { left: number; top: number; away: { x: number; y: number }; children: ReactNode }) {
  // Set out from the point it is given, into the room.
  const shift = `translate(${away.x > 0 ? 0 : away.x < 0 ? -100 : -50}%, ${away.y > 0 ? 0 : away.y < 0 ? -100 : -50}%)`;
  return (
    <span className={overlay.chip} data-testid="above-name" style={{ left: left + away.x * NAME_OFF_PX, top: top + away.y * NAME_OFF_PX, transform: shift }}>
      {children}
    </span>
  );
}
const NAME_OFF_PX = 14;

function WallName({ mark: { on }, scale, text }: { mark: WallMark; scale: number; text: string }) {
  const [along, across] = [on.centre * scale, on.at * scale];
  return (
    <Name left={on.alongX ? along : across} top={on.alongX ? across : along} away={on.alongX ? { x: 0, y: on.inward } : { x: on.inward, y: 0 }}>
      {text}
    </Name>
  );
}

function StripName({ mark, screen, scale, text }: { mark: StripMark; screen: AboveMarks["screen"]; scale: number; text: string }) {
  if (mark.behind && screen) return <Name left={screen.x * scale} top={screen.y * scale - BEHIND_PX + 10} away={{ x: 0, y: 1 }}>{text}</Name>;
  const [xs, ys] = [mark.points.map((p) => p.x), mark.points.map((p) => p.y)];
  const [x, y] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  // Its height stands past the wall, or under a run that is on none.
  const away = mark.outward ? { x: 0 - mark.outward.x, y: 0 - mark.outward.y } : { x: 0, y: -1 };
  return <Name left={x * scale} top={(mark.outward ? y : Math.min(...ys)) * scale} away={away}>{text}</Name>;
}
