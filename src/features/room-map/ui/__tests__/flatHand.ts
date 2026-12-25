import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";

import { type RoomMapConfig, stripCentre } from "@/shared/contracts/roomMap";

import { ringRadius } from "../../model/aboveMarks";
import { middleOf } from "../../model/carryLanding";
import { type FlatView, wholeRoom } from "../../model/flatRoom";
import { parseObjectId } from "../../model/objectId";
import { __resetFlatViewForTests } from "../../state/useFlatView";
import { ROOM_MAP_FIT_INSETS } from "../dock/dockGeometry";

const VIEW = { width: 1000, height: 800 };

/** The flat picture gets a size to lie in, and is seen whole again for each test. */
export function layFlat(): void {
  beforeEach(() => {
    __resetFlatViewForTests();
    for (const [side, size] of Object.entries({ clientWidth: VIEW.width, clientHeight: VIEW.height })) Object.defineProperty(HTMLElement.prototype, side, { configurable: true, get: () => size });
  });
  afterEach(() => {
    for (const side of ["clientWidth", "clientHeight"]) Reflect.deleteProperty(HTMLElement.prototype, side);
  });
}

export const picture = (): HTMLElement => screen.getByTestId("room-flat");
export const drawn = (objectId: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-flat="${objectId}"], [data-above="${objectId}"]`);

/** The hand on a room seen whole. Points are metres on the plan; ⌥ is held on a drag unless told, so nothing is caught. */
export function handOn(room: () => RoomMapConfig) {
  const view = (): FlatView => wholeRoom(VIEW, ROOM_MAP_FIT_INSETS, room().dimensions);
  const at = (x: number, y: number) => ({ clientX: view().x + x * view().scale, clientY: view().y + y * view().scale });
  const spotOf = (objectId: string): [number, number] => {
    const map = room();
    const ref = parseObjectId(objectId);
    const middle = middleOf(map, objectId);
    // A house lamp is taken by its ring: what stands under it is there in its middle.
    if (middle) return [middle.x + (ref?.kind === "decor" ? ringRadius(view().scale) / view().scale : 0), middle.y];
    if (ref?.kind === "usb") {
      const strip = map.usbStrips.find((s) => s.stripId === ref.stripId)!;
      return strip.corners?.length ? [strip.startX, strip.startY] : [stripCentre(strip).x, stripCentre(strip).y];
    }
    const hung = map.structures?.find((s) => objectId.endsWith(`-${s.id}`)) as { x: number; y: number };
    return [hung.x, hung.y];
  };
  const press = (x: number, y: number, init: MouseEventInit = {}) => {
    fireEvent.pointerDown(picture(), { ...at(x, y), pointerId: 1, button: 0, ...init });
    fireEvent.pointerUp(picture(), { ...at(x, y), pointerId: 1, button: 0, ...init });
  };
  return {
    at,
    spotOf,
    press,
    pick: (objectId: string, shiftKey = false) => press(...spotOf(objectId), { shiftKey }),
    drag: ([x, y]: [number, number], [tx, ty]: [number, number], { up = true, steps = 1, ...init }: MouseEventInit & { up?: boolean; steps?: number } = {}) => {
      fireEvent.pointerDown(picture(), { ...at(x, y), pointerId: 1, button: 0, ...init });
      for (let i = 1; i <= steps; i++) fireEvent.pointerMove(picture(), { ...at(x + ((tx - x) * i) / steps, y + ((ty - y) * i) / steps), pointerId: 1, altKey: true, ...init });
      if (up) fireEvent.pointerUp(picture(), { ...at(tx, ty), pointerId: 1, altKey: true, ...init });
    },
  };
}
