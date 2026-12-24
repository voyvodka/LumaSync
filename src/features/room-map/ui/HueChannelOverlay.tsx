import { memo, useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { HueChannelPlacement, HueZone, RoomDimensions } from "@/shared/contracts/roomMap";
import { findHueChannel } from "@/shared/contracts/roomMap";
import { clamp } from "@/shared/lib/math";
import { hueChannelObjectId } from "../model/objectId";
import { findBoundZone, hueToMetres, hueToPlanMetres, moveHueChannelToWorld, planMetresToHue, resolveHueChannelWorld } from "../model/hueChannelPosition";
import type { SnapResult } from "../model/snapGeometry";
import type { SnapDragExtra } from "../state/useSnapGuides";
import { type CubeFootprint, zoneRect } from "../model/zoneRect";
import { getZoneColor } from "../model/zoneColor";
import { hueChannelDotText, hueChannelName } from "../model/hueChannelLabel";
import { fanOutStacked } from "../model/stackFan";
import { markDragging } from "./objects/dragIntent";
import { usePointerDrag } from "./objects/usePointerDrag";
import { withCubeEdge, zoneEdge } from "../model/zoneCube";
import { ZoneResizeHandles } from "./ZoneResizeHandles";
import { cx } from "@/shared/lib/cx";

interface HueChannelOverlayProps {
  channels: HueChannelPlacement[];
  /** A one-sided light's facing in plan degrees (0 toward the TV wall), drawn as a beam off its dot. */
  facings?: ReadonlyMap<number, number>;
  /** Channels that hang overhead, drawn in a dashed ring as a ceiling plan draws what is above. */
  overhead?: ReadonlySet<number>;
  pxPerMeter: number;
  roomWidthM: number;
  roomDepthM: number;
  /** Caps a resized zone: a cube in metres stops at the ceiling. */
  roomHeightM: number;
  zoom?: number;
  selectedId: string | null;
  onSelect: (channelIndex: number) => void;
  onChange: (updated: HueChannelPlacement) => void;
  /** When true, space is held — don't start drag */
  panMode?: boolean;
  /** Bridge ids the area reports, or `null`/absent when no clean read has
   *  landed. A placement outside a non-null set is drawn as a ghost; `null`
   *  marks nothing, because "cannot tell" is not "everything is gone". */
  liveChannelIds?: ReadonlySet<number> | null;
  /**
   * When set, the overlay enters "Hue zone scope" mode:
   * - Channels bound to this zone render at zone-relative coordinates
   *   resolved against the zone's center+scale.
   * - Channels NOT in the zone render greyed out and pointer-disabled.
   * - The zone center marker + bounds box are drawn behind the channels.
   * - Drag updates emit `zoneRelativePosition` (and the absolute fields
   *   are kept consistent so legacy consumers still work).
   */
  activeHueZone?: HueZone | null;
  /** `held` for a key's run of steps, which is one undo step. */
  onHueZoneCenterChange?: (zoneId: string, centerX: number, centerY: number, held?: boolean) => void;
  /** The lights' colour and level while they are on, as the room view draws them; absent while off. */
  glow?: { colour: string; level: number } | null;
  /** Lines a dragged light up with the room's pieces and its other lights; ⌥ drags it free. */
  onSnapDragMove?: (id: string, x: number, y: number, w: number, h: number, extra?: SnapDragExtra) => SnapResult;
  onSnapDragEnd?: () => void;
  /** Called once when a grip on the active zone's bounds is let go. */
  onHueZoneResize?: (zoneId: string, footprint: CubeFootprint) => void;
  /**
   * When supplied, every zone in the array renders its
   * dashed bounds box on the canvas (not just the active one). Passive
   * zones render dimmer and without the center-drag handle so they
   * cannot be accidentally moved while selecting elsewhere; the active
   * zone (if any) keeps its full chrome and is matched by id so the
   * drag-time DOM lookup (`data-zone-bounds-id`) still resolves a
   * single element.
   *
   * This list also drives the
   * channel-bound zone lookup used by the drag handler and the world-
   * pos derivation, so it MUST stay populated even when the user
   * toggles the dashed-bounds visibility off. Pair this with the
   * `hidePassiveZoneBounds` flag below to hide the dashed boxes for
   * non-active zones without breaking the channel zone-binding.
   */
  allHueZones?: HueZone[];
  /**
   * When true, suppress the dashed bounds-box rendering for every
   * zone except the active one. Channel positions are still resolved
   * through their bound zone via `allHueZones` — only the visual
   * outline is hidden.
   */
  hidePassiveZoneBounds?: boolean;
}

/** A dragged light stays inside its zone's box. A zero `scale*` (a degenerate zone) is taken as 1. */
function clampWithinZone(worldX: number, worldY: number, zone: HueZone): { x: number; y: number } {
  const along = (world: number, centre: number, scale: number) => {
    const s = scale === 0 ? 1 : scale;
    return clamp(centre + s * clamp((clamp(world, -1, 1) - centre) / s, -1, 1), -1, 1);
  };
  return { x: along(worldX, zone.centerX, zone.scaleX), y: along(worldY, zone.centerY, zone.scaleY) };
}

/** `allHueZones` is canonical, but an embed may pass only the active zone —
 *  keep resolving through it so a bound channel does not fall back to `ch.x/y`. */
function withActiveZone(
  zones: readonly HueZone[],
  active: HueZone | null | undefined,
): readonly HueZone[] {
  return active && !zones.some((z) => z.id === active.id) ? [...zones, active] : zones;
}

interface DotPress {
  channelIndex: number;
  startX: number;
  startY: number;
  /** Where the light is as last painted, in the Hue cube: what a release writes. */
  at: { x: number; y: number };
  /** The dot's positioned wrapper, and where it was drawn at the press. */
  wrapper: HTMLElement | null;
  home: { left: string; top: string };
}

interface CentrePress {
  zone: HueZone;
  at: { x: number; y: number };
  marker: HTMLElement;
  markerStart: { left: string; top: string };
  bounds: HTMLElement | null;
  boundsStart: { left: number; top: number } | null;
  lights: { el: HTMLElement; left: number; top: number }[];
}

/** Which walls the zone box is flush against. Exported for tests: the drag path
 *  is imperative DOM, the decision is arithmetic. A degenerate zone (half-scale
 *  past 1) already overflows the cube, so it reports nothing rather than all four. */
export function pinnedZoneEdges(
  center: { centerX: number; centerY: number },
  scale: { halfScaleX: number; halfScaleY: number },
): string {
  const { halfScaleX, halfScaleY } = scale;
  // Tolerant, not `===`: the drag path compares a value against the very bound
  // `clamp` returned so it would match exactly, but a centre that has been
  // round-tripped through the backend carries float noise, and `-1 + 0.6` is
  // not `-0.4`. Exact equality would silently stop lighting the edge.
  const atWall = (value: number, bound: number) => Math.abs(value - bound) <= 1e-6;
  const edges: string[] = [];
  if (halfScaleY <= 1) {
    if (atWall(center.centerY, 1 - halfScaleY)) edges.push("top");
    if (atWall(center.centerY, -1 + halfScaleY)) edges.push("bottom");
  }
  if (halfScaleX <= 1) {
    if (atWall(center.centerX, -1 + halfScaleX)) edges.push("left");
    if (atWall(center.centerX, 1 - halfScaleX)) edges.push("right");
  }
  return edges.join(" ");
}

/**
 * Renders Hue channel dots on the room map canvas.
 *
 * Positions are computed in pixels (pxPerMeter * room metres) so they stay
 * aligned with all other room objects regardless of panel open/close resizing.
 */
/** Cube units an arrow key moves a zone centre; with Shift, the larger step. */
const ZONE_CENTER_KEY_STEP = 0.05;
const ZONE_CENTER_KEY_STEP_LARGE = 0.2;
/** Hue +y is the TV wall, the top of the canvas. */
const ARROW_DELTAS: Record<string, { x: number; y: number }> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: 1 },
  ArrowDown: { x: 0, y: -1 },
};

/** The centre as the zone's cube allows it, the same rule the write applies. */
function clampZoneCenter(zone: HueZone, x: number, y: number, room: RoomDimensions) {
  const cube = withCubeEdge(zone, zoneEdge(zone, room), room, { x, y, z: zone.centerZ });
  return { x: cube.centerX, y: cube.centerY };
}

export const HueChannelOverlay = memo(function HueChannelOverlay({
  channels,
  liveChannelIds,
  pxPerMeter,
  roomWidthM,
  roomDepthM,
  roomHeightM,
  zoom = 1,
  selectedId,
  onSelect,
  onChange,
  panMode = false,
  activeHueZone = null,
  onHueZoneCenterChange,
  onHueZoneResize,
  onSnapDragMove,
  onSnapDragEnd,
  glow = null,
  allHueZones,
  hidePassiveZoneBounds = false,
  facings,
  overhead,
}: HueChannelOverlayProps) {
  const { t } = useTranslation();

  // The full list, not just the active zone — the drag handler must resolve
  // `ch.zoneId` for passive zones too. See docs/architecture/room-map.md.
  const resolvableZones = withActiveZone(allHueZones ?? [], activeHueZone);

  // Back where React last drew it, before the edit: a drop the map refuses or cuts short changes no
  // style prop, and React leaves what the drag painted.
  const putBackDot = (press: DotPress) => {
    if (press.wrapper) Object.assign(press.wrapper.style, press.home);
  };
  // `lift: false` on both: the dot lifts its wrapper, and the zone's centre lifts nothing.
  const dotDrag = usePointerDrag<DotPress>(
    {
      move: (travel, press) => {
        markDragging(press.wrapper, true);
        const effectivePpm = pxPerMeter * zoom;
        const dxHue = (travel.dx / effectivePpm) / roomWidthM * 2;
        // Y inverted: CSS down = Hue y decrease
        const dyHue = -(travel.dy / effectivePpm) / roomDepthM * 2;

        let newX = clamp(press.startX + dxHue, -1, 1);
        let newY = clamp(press.startY + dyHue, -1, 1);

        // Clamp through the bound zone on every drag, selected or not — see
        // docs/architecture/room-map.md. `allHueZones` is canonical; the fallback to
        // `activeHueZone` covers callers that do not pass the full list.
        const ch = findHueChannel(channels, press.channelIndex);
        const boundZone = ch ? findBoundZone(ch, resolvableZones) : null;
        if (boundZone) {
          ({ x: newX, y: newY } = clampWithinZone(newX, newY, boundZone));
        }
        // Snapped where the zone has put it, and kept only if the guide lies inside the zone too.
        if (onSnapDragMove) {
          const at = hueToPlanMetres({ x: newX, y: newY }, roomWidthM, roomDepthM);
          const snap = onSnapDragMove(hueChannelObjectId(press.channelIndex), at.x, at.y, 0, 0, { free: travel.altKey });
          if (!travel.altKey && (snap.snapX !== null || snap.snapY !== null)) {
            const held = planMetresToHue(snap.snapX ?? at.x, snap.snapY ?? at.y, roomWidthM, roomDepthM);
            const inside = boundZone ? clampWithinZone(held.x, held.y, boundZone) : null;
            if (!inside || (Math.abs(inside.x - held.x) < 1e-9 && Math.abs(inside.y - held.y) < 1e-9)) {
              newX = clamp(held.x, -1, 1);
              newY = clamp(held.y, -1, 1);
            } else {
              onSnapDragEnd?.();
            }
          }
        }
        press.at = { x: newX, y: newY };

        // Imperative, to avoid a re-render per move. The NaN guards mirror the
        // render path — this bypasses it, so it does not inherit them.
        if (press.wrapper) {
          const rawLeft = hueToMetres(newX, roomWidthM) * pxPerMeter;
          const rawTop = hueToMetres(-newY, roomDepthM) * pxPerMeter;
          press.wrapper.style.left = `${Number.isFinite(rawLeft) ? rawLeft : 0}px`;
          press.wrapper.style.top = `${Number.isFinite(rawTop) ? rawTop : 0}px`;
        }
      },
      drop: (_travel, press) => {
        markDragging(press.wrapper, false);
        onSnapDragEnd?.();
        putBackDot(press);
        const ch = findHueChannel(channels, press.channelIndex);
        if (ch && (press.at.x !== press.startX || press.at.y !== press.startY)) {
          // Through the zone that bounded the drag, selected or not: the three paths must agree on it.
          onChange(moveHueChannelToWorld(ch, resolvableZones, press.at.x, press.at.y));
        }
      },
      // A click, Esc, or the system taking the pointer: the dot goes back where it was drawn.
      cancel: (press, carried) => {
        markDragging(press.wrapper, false);
        onSnapDragEnd?.();
        if (carried) putBackDot(press);
      },
    },
    { lift: false },
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>, ch: HueChannelPlacement, fan?: { dx: number; dy: number }) => {
    if (panMode) return;
    e.stopPropagation();
    onSelect(ch.channelIndex);
    if (ch.locked) return;

    // From where the dot is drawn, not `ch.x/y`: for a bound channel those are
    // leftovers a zone move or an assignment never updated, and the drag
    // jumped the dot to them.
    const drawn = resolveHueChannelWorld(ch, resolvableZones);
    // A light fanned out of a stack is dragged from where it is drawn, so it lands where it is let go.
    const start = fan
      ? {
          x: clamp(drawn.x + (fan.dx / pxPerMeter / roomWidthM) * 2, -1, 1),
          y: clamp(drawn.y - (fan.dy / pxPerMeter / roomDepthM) * 2, -1, 1),
        }
      : drawn;
    const wrapper = e.currentTarget.parentElement;
    dotDrag.start(e, {
      channelIndex: ch.channelIndex,
      startX: start.x,
      startY: start.y,
      at: start,
      wrapper,
      home: { left: wrapper?.style.left ?? "", top: wrapper?.style.top ?? "" },
    });
  };

  const unpin = (press: CentrePress) => {
    if (press.bounds) delete press.bounds.dataset.zonePinned;
  };
  const putBackCentre = (press: CentrePress) => {
    Object.assign(press.marker.style, press.markerStart);
    if (press.bounds && press.boundsStart) {
      press.bounds.style.left = `${press.boundsStart.left}px`;
      press.bounds.style.top = `${press.boundsStart.top}px`;
    }
    for (const c of press.lights) {
      c.el.style.left = `${c.left}px`;
      c.el.style.top = `${c.top}px`;
    }
  };
  const centreDrag = usePointerDrag<CentrePress>(
    {
      move: (travel, press) => {
        const { zone } = press;
        const effectivePpm = pxPerMeter * zoom;
        const dxHue = (travel.dx / effectivePpm) / roomWidthM * 2;
        const dyHue = -(travel.dy / effectivePpm) / roomDepthM * 2;
        const { x: newCx, y: newCy } = clampZoneCenter(zone, zone.centerX + dxHue, zone.centerY + dyHue, {
          widthMeters: roomWidthM,
          depthMeters: roomDepthM,
          heightMeters: roomHeightM,
        });
        press.at = { x: newCx, y: newCy };

        // Pixel delta from start, used to imperatively translate the bounds box and bound channels.
        const deltaLeftPx = (hueToMetres(newCx, roomWidthM) - hueToMetres(zone.centerX, roomWidthM)) * pxPerMeter;
        const deltaTopPx = (hueToMetres(-newCy, roomDepthM) - hueToMetres(-zone.centerY, roomDepthM)) * pxPerMeter;

        press.marker.style.left = `${hueToMetres(newCx, roomWidthM) * pxPerMeter}px`;
        press.marker.style.top = `${hueToMetres(-newCy, roomDepthM) * pxPerMeter}px`;

        if (press.bounds && press.boundsStart) {
          press.bounds.style.left = `${press.boundsStart.left + deltaLeftPx}px`;
          press.bounds.style.top = `${press.boundsStart.top + deltaTopPx}px`;
          // The centre stops `scale` short of the wall, so on a large
          // zone the marker parks far from the edge it is actually
          // pinned against and the drag reads as broken. Name the edge.
          press.bounds.dataset.zonePinned = pinnedZoneEdges(
            { centerX: newCx, centerY: newCy },
            { halfScaleX: Math.abs(zone.scaleX), halfScaleY: Math.abs(zone.scaleY) },
          );
        }
        // `zoneRelativePosition` is unchanged — only the world position
        // it projects to moves with the zone.
        for (const c of press.lights) {
          c.el.style.left = `${c.left + deltaLeftPx}px`;
          c.el.style.top = `${c.top + deltaTopPx}px`;
        }
      },
      drop: (_travel, press) => {
        unpin(press);
        putBackCentre(press);
        if (press.at.x !== press.zone.centerX || press.at.y !== press.zone.centerY) {
          onHueZoneCenterChange?.(press.zone.id, press.at.x, press.at.y);
        }
      },
      // Esc or a pointer the system took: the zone and its lights go back, nothing is written.
      cancel: (press, carried) => {
        unpin(press);
        if (carried) putBackCentre(press);
      },
    },
    { lift: false },
  );
  // An undo or a refusal can take the zone away mid-drag.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the zone's id is the trigger.
  useEffect(() => () => centreDrag.cancel(), [activeHueZone?.id]);

  // The bounds box AND every dot bound to this zone
  // have to follow the centre. See docs/architecture/room-map.md.
  const startCentreDrag = (e: React.PointerEvent<HTMLDivElement>, zone: HueZone) => {
    if (panMode || !onHueZoneCenterChange) return;
    e.stopPropagation();
    const marker = e.currentTarget;
    const overlayRoot = marker.parentElement;
    const bounds = overlayRoot?.querySelector<HTMLElement>(`[data-zone-bounds-id="${zone.id}"]`) ?? null;
    const lights = Array.from(overlayRoot?.querySelectorAll<HTMLElement>(`[data-zone-channel-id="${zone.id}"]`) ?? []);
    centreDrag.start(e, {
      zone,
      at: { x: zone.centerX, y: zone.centerY },
      marker,
      markerStart: { left: marker.style.left, top: marker.style.top },
      bounds,
      boundsStart: bounds ? { left: parseFloat(bounds.style.left || "0"), top: parseFloat(bounds.style.top || "0") } : null,
      lights: lights.map((el) => ({ el, left: parseFloat(el.style.left || "0"), top: parseFloat(el.style.top || "0") })),
    });
  };

  // By place in the list, as the dock and the 3D room colour a zone that stores none.
  const zoneColour = (zone: HueZone) => getZoneColor(zone, resolvableZones.findIndex((z) => z.id === zone.id));

  // ── Zone bounds + center marker (rendered behind channels) ──
  // Factored into a helper so we can render bounds for *any*
  // zone (passive list) using the same projection math.
  const computeZoneBoundsBox = (zone: HueZone) => {
    const rect = zoneRect(zone, roomWidthM, roomDepthM);
    const centre = hueToPlanMetres({ x: zone.centerX, y: zone.centerY }, roomWidthM, roomDepthM);
    return {
      leftPx: rect.x0 * pxPerMeter,
      rightPx: rect.x1 * pxPerMeter,
      topPx: rect.y0 * pxPerMeter,
      bottomPx: rect.y1 * pxPerMeter,
      centerLeftPx: centre.x * pxPerMeter,
      centerTopPx: centre.y * pxPerMeter,
      color: zoneColour(zone),
    };
  };
  const zoneBoundsBox = activeHueZone ? computeZoneBoundsBox(activeHueZone) : null;
  // Passive zones render dimmer and without the centre handle. Matched by id,
  // so the drag-time `[data-zone-bounds-id=...]` lookup stays single-element.
  const passiveZones = hidePassiveZoneBounds
    ? []
    : (allHueZones ?? []).filter(
        (z) => !activeHueZone || z.id !== activeHueZone.id,
      );

  const placed = channels.map((ch) => {
    // Render from zone-relative coords for any bound channel: the absolute
    // `ch.x/y` is stale leftover and passive zones would visibly drift.
    const { x: worldX, y: worldY } = resolveHueChannelWorld(ch, resolvableZones);
    // NaN has real sources here (failed mid-drag invoke, `pxPerMeter` 0 at
    // mount) and React would stamp it into `style.left`. See room-map.md.
    const rawLeftPx = hueToMetres(worldX, roomWidthM) * pxPerMeter;
    // Invert Y: CSS y grows downward; Hue +y (the TV wall) is the canvas top.
    const rawTopPx = hueToMetres(-worldY, roomDepthM) * pxPerMeter;
    return {
      ch,
      leftPx: Number.isFinite(rawLeftPx) ? rawLeftPx : 0,
      topPx: Number.isFinite(rawTopPx) ? rawTopPx : 0,
    };
  });
  // In layer pixels, which the plan scales by `zoom`: divided by it, the fan keeps its size on screen.
  const fans = fanOutStacked(
    placed.map((p) => ({ id: p.ch.channelIndex, x: p.leftPx, y: p.topPx })),
    { near: 10 / zoom, radius: 16 / zoom, spacing: 22 / zoom },
  );

  return (
    <>
      {/* Passive zone bounds (read-only). Sits behind the
          active zone chrome so the active dashed border stays visually
          dominant. No center marker, no drag wiring, no chip — just the
          rectangle so the user can see where each zone lives. */}
      {passiveZones.map((zone) => {
        const box = computeZoneBoundsBox(zone);
        return (
          <div
            key={`passive-zone-${zone.id}`}
            className="pointer-events-none absolute rounded"
            style={{
              left: box.leftPx,
              top: box.topPx,
              width: box.rightPx - box.leftPx,
              height: box.bottomPx - box.topPx,
              border: `1px dashed color-mix(in srgb, ${box.color} 35%, transparent)`,
              background: `color-mix(in srgb, ${box.color} 1.5%, transparent)`,
              zIndex: 17,
              opacity: 0.6,
            }}
            aria-hidden
          />
        );
      })}
      {/* Zone bounds box + center marker — only when a Hue zone is active */}
      {activeHueZone && zoneBoundsBox && (
        <>
          {/* Zone label chip — pinned at bounds top-left so the user can
              read the active zone name at a glance even when the dashed
              border is faint or partially off-screen. */}
          <div
            data-zone-chip-id={activeHueZone.id}
            className="lm-room-zone-chip"
            // Screen-sized like the dots: at a high zoom the chip grew with the plan.
            style={{
              left: Math.max(8 / zoom, zoneBoundsBox.leftPx + 6 / zoom),
              top: Math.max(8 / zoom, zoneBoundsBox.topPx - 22 / zoom),
              transform: `scale(${1 / zoom})`,
              transformOrigin: "0 0",
            }}
            aria-hidden
          >
            <span
              className="lm-room-zone-chip-dot"
              style={{ background: zoneBoundsBox.color }}
            />
            <span>{activeHueZone.name}</span>
            <span className="lm-room-zone-chip-tip">
              {t("roomMap:hueZones.activeChipTip")}
            </span>
          </div>
          <div
            data-zone-bounds-id={activeHueZone.id}
            className="pointer-events-none absolute rounded"
            style={{
              left: zoneBoundsBox.leftPx,
              top: zoneBoundsBox.topPx,
              width: zoneBoundsBox.rightPx - zoneBoundsBox.leftPx,
              height: zoneBoundsBox.bottomPx - zoneBoundsBox.topPx,
              // Soft: the label chip carries the zone's identity; the outline only has to hold the grips.
              border: `1px dashed color-mix(in srgb, ${zoneBoundsBox.color} 80%, transparent)`,
              background: `color-mix(in srgb, ${zoneBoundsBox.color} 6%, transparent)`,
              zIndex: 18,
            }}
            aria-hidden
          >
            {onHueZoneResize && (
              <ZoneResizeHandles
                zone={activeHueZone}
                widthM={roomWidthM}
                depthM={roomDepthM}
                heightM={roomHeightM}
                pxPerMeter={pxPerMeter}
                zoom={zoom}
                panMode={panMode}
                onResize={onHueZoneResize}
              />
            )}
          </div>
          <div
            role="button"
            tabIndex={0}
            data-zone-center-id={activeHueZone.id}
            aria-label={t("roomMap:hueZones.centerMarkerAriaLabel", { name: activeHueZone.name })}
            title={t("roomMap:hueZones.centerMarkerAriaLabel", { name: activeHueZone.name })}
            className="absolute flex h-3 w-3 cursor-grab items-center justify-center rounded-full ring-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/60"
            style={{
              left: zoneBoundsBox.centerLeftPx,
              top: zoneBoundsBox.centerTopPx,
              transform: "translate(-50%, -50%)",
              background: zoneBoundsBox.color,
              boxShadow: `0 0 0 2px rgba(0,0,0,0.4), 0 0 0 4px ${zoneBoundsBox.color}`,
              zIndex: 19,
              touchAction: "none",
            }}
            onKeyDown={(e) => {
              const step = e.shiftKey ? ZONE_CENTER_KEY_STEP_LARGE : ZONE_CENTER_KEY_STEP;
              const delta = ARROW_DELTAS[e.key];
              if (!delta || !onHueZoneCenterChange) return;
              // The editor's own arrow keys would also nudge the selection or pan the map.
              e.preventDefault();
              e.stopPropagation();
              const next = clampZoneCenter(
                activeHueZone,
                activeHueZone.centerX + delta.x * step,
                activeHueZone.centerY + delta.y * step,
                { widthMeters: roomWidthM, depthMeters: roomDepthM, heightMeters: roomHeightM },
              );
              if (next.x !== activeHueZone.centerX || next.y !== activeHueZone.centerY) {
                onHueZoneCenterChange(activeHueZone.id, next.x, next.y, true);
              }
            }}
            onPointerDown={(e) => startCentreDrag(e, activeHueZone)}
            {...centreDrag.bind}
          />
        </>
      )}

      {placed.map(({ ch, leftPx, topPx }) => {
        const fan = fans.get(ch.channelIndex);

        const isSelected = selectedId === hueChannelObjectId(ch.channelIndex);
        // When a Hue zone is active, channels NOT bound to it
        // are visually de-emphasised and pointer-disabled so the editor
        // becomes focused on the zone subset.
        const isInActiveHueZone = activeHueZone !== null && ch.zoneId === activeHueZone.id;
        const dimmedByHueZone = activeHueZone !== null && !isInActiveHueZone;

        const ring = isInActiveHueZone ? `0 0 0 2px ${zoneColour(activeHueZone)}` : null;

        const isGhost =
          liveChannelIds != null && ch.channelId != null && !liveChannelIds.has(ch.channelId);
        const halo = glow && !isGhost && !dimmedByHueZone ? `0 0 ${4 + 10 * glow.level}px ${1 + 3 * glow.level}px ${glow.colour}` : null;
        const ringStyle: React.CSSProperties = ring || halo ? { boxShadow: [ring, halo].filter(Boolean).join(", ") } : {};
        const baseLabel = hueChannelName(ch, t);
        const facing = facings?.get(ch.channelIndex);
        const isOverhead = overhead?.has(ch.channelIndex) ?? false;
        const dotLabel = isGhost
          ? t("roomMap:hueChannel.ghostLabel", { name: baseLabel })
          : isOverhead
            ? t("roomMap:hueChannel.overheadLabel", { name: baseLabel })
            : baseLabel;

        return (
          <div
            key={ch.channelIndex}
            // Tag bound channels so the zone-center drag
            // handler can imperatively translate them by the same delta
            // as the dashed bounds box.
            data-zone-channel-id={isInActiveHueZone ? activeHueZone?.id : undefined}
            data-object-id={hueChannelObjectId(ch.channelIndex)}
            data-lit={halo ? "" : undefined}
            className="absolute"
            style={{
              left: leftPx + (fan?.dx ?? 0),
              top: topPx + (fan?.dy ?? 0),
              transform: "translate(-50%, -50%)",
              zIndex: 20,
              touchAction: "none",
            }}
          >
            {facing !== undefined && (
              <span
                aria-hidden="true"
                data-testid="hue-facing"
                className="lm-room-hue-beam pointer-events-none absolute left-1/2 top-1/2"
                style={{ transform: `rotate(${facing - 90}deg)` }}
              />
            )}
            {isOverhead && !isGhost && (
              <span
                aria-hidden="true"
                data-testid="hue-overhead"
                className={cx(
                  "lm-room-hue-overhead pointer-events-none absolute left-1/2 top-1/2",
                  isSelected && "lm-room-hue-overhead--selected",
                  dimmedByHueZone && "opacity-30",
                )}
                // The layer scales with the zoom; the dash should not.
                style={{ borderWidth: 1 / zoom }}
              />
            )}
            {fan && (
              // A thread back to the spot the bridge has it at.
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-1/2 top-1/2 bg-white/40"
                style={{
                  width: Math.hypot(fan.dx, fan.dy),
                  height: 1 / zoom,
                  transformOrigin: "0 50%",
                  transform: `rotate(${(Math.atan2(-fan.dy, -fan.dx) * 180) / Math.PI}deg)`,
                }}
              />
            )}
            <div
              role="button"
              // Dimmed dots take no pointer, so the keyboard must not reach them either.
              tabIndex={dimmedByHueZone ? -1 : 0}
              aria-disabled={dimmedByHueZone || undefined}
              aria-pressed={isSelected}
              aria-label={dotLabel}
              className={cx(
                // The disc is 12 px; the ring around it makes a 28 px target.
                "relative flex items-center justify-center rounded-full border-2 text-[8px] font-bold select-none before:absolute before:-inset-2 before:rounded-full before:content-['']",
                isSelected ? "w-4 h-4" : "w-3 h-3",
                isGhost
                  ? "lm-room-hue-dot--ghost border-dashed"
                  : isSelected
                    ? "bg-white border-white text-zinc-900"
                    : "bg-white/80 border-zinc-400 text-zinc-900",
                "cursor-grab active:cursor-grabbing",
                dimmedByHueZone ? "opacity-30 cursor-not-allowed pointer-events-none" : "",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/60",
              )}
              style={{ touchAction: "none", ...ringStyle }}
              onPointerDown={(e) => {
                if (dimmedByHueZone) return;
                handlePointerDown(e, ch, fan);
              }}
              {...dotDrag.bind}
              onClick={(e) => {
                e.stopPropagation();
                // A pointer's press already picked it; picking again would undo a ⇧-pick.
                if (e.detail === 0) onSelect(ch.channelIndex);
              }}
              onKeyDown={(e) => {
                if (dimmedByHueZone) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelect(ch.channelIndex);
                }
              }}
            >
              {hueChannelDotText(ch.channelId)}
            </div>
            <span
              aria-hidden="true"
              data-testid="hue-name"
              data-shown={isSelected || undefined}
              className="lm-room-hue-name"
              style={{ "--lm-hue-name-scale": 1 / zoom } as React.CSSProperties}
            >
              {baseLabel}
            </span>
          </div>
        );
      })}
    </>
  );
});
