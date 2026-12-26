import { fireEvent, render, screen } from "@testing-library/react";
import type { TFunction } from "i18next";
import { vi } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { lightNames } from "../../../model/lightNames";
import type { LightNow } from "../../../state/useUsbStripStatus";
import type { Blink } from "../../view/hueBlink";
import { CardBar } from "../CardBar";
import { HeightStick } from "../HeightStick";
import { type CardActions, type CardSource, type CardTarget, DockCard } from "../DockCard";

/** A 5 × 4 × 2.5 m room with nothing in it. */
export const ROOM: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 } };

export const cardActions = () => ({
  onUpdateTvAnchor: vi.fn<CardActions["onUpdateTvAnchor"]>(),
  onFollowMonitor: vi.fn<CardActions["onFollowMonitor"]>(),
  onUpdateStands: vi.fn<CardActions["onUpdateStands"]>(),
  onUpdateFurniture: vi.fn<CardActions["onUpdateFurniture"]>(),
  onUpdateDesk: vi.fn<CardActions["onUpdateDesk"]>(),
  onUpdateUsbStrip: vi.fn<CardActions["onUpdateUsbStrip"]>(),
  onUpdateImageLayer: vi.fn<CardActions["onUpdateImageLayer"]>(),
  onMoveObject: vi.fn<CardActions["onMoveObject"]>(),
  onHueChannelHeightChange: vi.fn<CardActions["onHueChannelHeightChange"]>(),
  onUpdateHueChannel: vi.fn<CardActions["onUpdateHueChannel"]>(),
  onTurnHueLamp: vi.fn<CardActions["onTurnHueLamp"]>(),
  onBringLampTogether: vi.fn<CardActions["onBringLampTogether"]>(),
  onUpdateDecorLight: vi.fn<CardActions["onUpdateDecorLight"]>(),
  onDecorLightHeightChange: vi.fn<CardActions["onDecorLightHeightChange"]>(),
  onDriveDecorWithHue: vi.fn<CardActions["onDriveDecorWithHue"]>(),
  onUpdateWallItem: vi.fn<CardActions["onUpdateWallItem"]>(),
  onRename: vi.fn<CardActions["onRename"]>(),
  onToggleLock: vi.fn<CardActions["onToggleLock"]>(),
  onDuplicate: vi.fn<CardActions["onDuplicate"]>(),
  onDelete: vi.fn<CardActions["onDelete"]>(),
  onRotate: vi.fn<CardActions["onRotate"]>(),
  onUpdateHueZone: vi.fn<CardActions["onUpdateHueZone"]>(),
  onPreviewHueZone: vi.fn<CardActions["onPreviewHueZone"]>(() => false),
  onPreviewHueChannel: vi.fn<CardActions["onPreviewHueChannel"]>(() => false),
  onPreviewLightRise: vi.fn<CardActions["onPreviewLightRise"]>(() => false),
  onRenameHueZone: vi.fn<CardActions["onRenameHueZone"]>(),
  onDeleteHueZone: vi.fn<CardActions["onDeleteHueZone"]>(),
  onAssignChannelToZone: vi.fn<CardActions["onAssignChannelToZone"]>(),
  onPickStripPoint: vi.fn<CardActions["onPickStripPoint"]>(),
  onManageUsb: vi.fn<NonNullable<CardActions["onManageUsb"]>>(),
  onOpenLedSetup: vi.fn<NonNullable<CardActions["onOpenLedSetup"]>>(),
});

/** How a drawn strip reads, by its status alone. */
export const lightNow = (status: LightNow["status"], port: string | null): LightNow => ({
  status,
  port,
  id: port === null ? null : "own",
  lit: false,
  word: status === "disconnected" ? "lights:state.notConnected" : null,
  away: status === "disconnected" || status === "unlinked",
  off: false,
  on: status === "connected" ? true : null,
});

/** No light has a name; the keys as the suites that render a card double them. */
export const NAMES = lightNames(new Map(), new Map(), ((key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key)) as unknown as TFunction);

export const cardSource = (over: Partial<CardSource> = {}): CardSource => ({
  config: ROOM,
  zones: [],
  channels: [],
  areaChannels: [],
  liveChannelIds: null,
  stripStatus: () => lightNow("unknown", null),
  hueBridgeStatus: "unknown",
  savedStrips: [],
  names: NAMES,
  lampFamilies: new Map(),
  blinkOf: (): Blink => ({ busy: false, blocked: null, failure: null, onPress: () => {} }),
  actions: cardActions(),
  ...over,
});

/** Beside the thing, where nothing is laid out. */
const follow = () => () => {};

/** The card for `target` in the bar, with its stick beside it, over mocked actions. Nothing is laid out here, so every field the
 *  bar would have room for is in it. */
export function renderCard(target: CardTarget, over: Partial<CardSource> = {}) {
  const actions = { ...cardActions(), ...over.actions } as ReturnType<typeof cardActions>;
  const onClose = vi.fn<() => void>();
  const card = (shown: CardTarget, changed: Partial<CardSource> = {}) => (
    <DockCard target={shown} group={null} source={cardSource({ ...over, ...changed, actions })}>
      {(parts) => (
        <>
          <CardBar card={parts} onClose={onClose} />
          {parts.stick && <HeightStick id={parts.id} field={parts.stick} ceiling={over.config?.dimensions?.heightMeters ?? ROOM.dimensions.heightMeters} follow={follow} onLeave={() => {}} />}
        </>
      )}
    </DockCard>
  );
  const view = render(card(target));
  /** The map answering an edit with a new record, and with what else changed around it. */
  const store = (next: CardTarget, changed?: Partial<CardSource>) => view.rerender(card(next, changed));
  return { ...view, actions, onClose, store };
}

/** Presses the height stick on its thumb and drags it through `metres` in a room `ceiling` high, still held. */
export function dragHeight(metres: readonly number[], ceiling = ROOM.dimensions.heightMeters): HTMLElement {
  const slider = screen.getByRole("slider");
  slider.getBoundingClientRect = () => new DOMRect(0, 0, 32, 1000);
  const at = (m: number) => ({ button: 0, pointerId: 1, clientY: (1 - m / ceiling) * 1000 });
  fireEvent.pointerDown(slider, at(Number(slider.getAttribute("aria-valuenow"))));
  for (const m of metres) fireEvent.pointerMove(slider, at(m));
  return slider;
}

/** Opens what the bar has no place for, by pointer: by keyboard the focus goes in with it. */
export const openMore = () => fireEvent.click(screen.getByTestId("dock-more"), { detail: 1 });

export const field = (name: string) => screen.getByRole("spinbutton", { name }) as HTMLInputElement;

export function type(input: HTMLInputElement, value: string) {
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
}
