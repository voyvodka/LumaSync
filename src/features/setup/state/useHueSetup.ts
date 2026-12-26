import { useEffect, useMemo, useRef, useState } from "react";

import { flattenAreaGroups } from "@/features/hue/model/areaGrouping";
import type { HueAreaRow } from "@/features/hue/model/onboardingTypes";
import { useHueAreaEditor, type HueAreaEditor } from "@/features/hue/state/useHueAreaEditor";
import { useHueAreaChoice } from "@/features/hue/ui/useHueAreaChoice";
import type { UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";
import { lightAdded } from "@/features/lights/state/lightAdded";
import { HUE_AREA_PLACE_FROM, type HueAreaLight, type HueAreaRoom, type HueAreaSpot } from "@/shared/contracts/hueAreas";
import { HUE_LIGHT_ID } from "@/shared/contracts/lights";
import { useStableCallback } from "@/shared/lib/useStableCallback";

/** What can be lit: an area the bridge has, or a Hue room an area is made of. */
export type HueChoice = { key: string; name: string | null; blocked: "held" | "noLights" | null; isCurrent: boolean } & (
  | { kind: "area"; area: HueAreaRow }
  | { kind: "room"; room: HueAreaRoom }
);

/** A lamp nothing says the place of. */
export type GuessedLamp = Pick<HueAreaLight, "serviceId" | "name" | "spot">;

/** The area this page made, which goes again if another room is wanted. */
interface MadeArea {
  areaId: string;
  roomId: string | null;
  guessed: readonly GuessedLamp[];
}

/** More than these would be the area's page once more. */
const LAMPS_ASKED = 2;

/** `configuration_type` of an area for the picture of a screen. */
const SCREEN_AREA = "screen";

export interface HueSetup {
  editor: HueAreaEditor;
  choices: readonly HueChoice[];
  /** The bridge has said what it has. */
  isRead: boolean;
  /** It is being asked. */
  isReading: boolean;
  /** The row at work. */
  busy: string | null;
  /** Reads the bridge anew. `mayTake`: the only thing it can be is taken without asking. `areasKnown`: just read. */
  begin: (mayTake: boolean, areasKnown?: boolean) => void;
  /** The page is left: nothing is taken without a press any more. */
  leave: () => void;
  take: (choice: HueChoice) => void;
  guessed: readonly GuessedLamp[];
  /** Where the user put a lamp. */
  spots: Readonly<Partial<Record<string, HueAreaSpot>>>;
  place: (lamp: GuessedLamp, spot: HueAreaSpot) => void;
}

function choicesOf(all: readonly HueAreaRow[], rooms: readonly HueAreaRoom[], chosenId: string | null, made: MadeArea | null): HueChoice[] {
  // The one made here stands as its room, not twice.
  const areas = all.filter(({ id }) => id !== made?.areaId);
  const isScreen = ({ kind }: HueAreaRow) => kind === SCREEN_AREA;
  return [
    ...[...areas.filter(isScreen), ...areas.filter((area) => !isScreen(area))].map((area): HueChoice => ({
      kind: "area",
      key: `area:${area.id}`,
      name: area.name,
      area,
      blocked: area.activeStreamer && area.id !== chosenId ? "held" : area.lightCount === 0 ? "noLights" : null,
      isCurrent: area.id === chosenId,
    })),
    ...rooms.map((room): HueChoice => ({
      kind: "room",
      key: `room:${room.roomId ?? ""}`,
      name: room.name,
      room,
      blocked: room.lightCount === 0 ? "noLights" : null,
      isCurrent: made !== null && made.roomId === room.roomId,
    })),
  ];
}

/** The one that is lit without asking: the only area, if it is one for a screen, or the only room of a bridge without areas. */
export function onlyChoice(choices: readonly HueChoice[]): HueChoice | null {
  const areas = choices.filter(({ kind }) => kind === "area");
  const [only, second] = (areas.length > 0 ? areas : choices).filter(({ blocked }) => blocked === null);
  if (only === undefined || second !== undefined || areas.length > 1) return null;
  return only.kind === "area" && only.area.kind !== SCREEN_AREA ? null : only;
}

/**
 * Which Hue lights light, once the bridge is paired: one press on a room makes an area of it, chooses it and lights it.
 * What was guessed on the way is put right afterwards. See docs/architecture/hue.md, "A room lights at once".
 */
export function useHueSetup({ hue, nameless, onLit }: { hue: UseHueOnboardingResult; nameless: string; onLit: () => void }): HueSetup {
  const [record, setRecord] = useState<MadeArea | null>(null);
  const [spots, setSpots] = useState<HueSetup["spots"]>({});
  // The answers go to the bridge one after the other.
  const answers = useRef<Promise<unknown>>(Promise.resolve());
  const [pressed, setPressed] = useState<string | null>(null);
  const mayTake = useRef(false);
  const making = useRef<Omit<MadeArea, "areaId"> | null>(null);

  const { pick: choose } = useHueAreaChoice(hue, true);
  const light = useStableCallback((areaId: string) => {
    choose(areaId);
    setRecord(making.current && { ...making.current, areaId });
    setSpots({});
    making.current = null;
    lightAdded.emit({ id: HUE_LIGHT_ID });
    onLit();
  });
  const editor = useHueAreaEditor({ hue, isChoosing: false, pick: light, nameless });

  const areas = useMemo(() => flattenAreaGroups(hue.areaGroups), [hue.areaGroups]);
  // Moved away from, on the Hue page say, it is an area like any other. None chosen says nothing: the choice is on its
  // way, or went with the area.
  if (record !== null && hue.selectedAreaId !== null && hue.selectedAreaId !== record.areaId) setRecord(null);
  // Deleted meanwhile, here or on the phone, it is made no more.
  const made = record !== null && areas.some(({ id }) => id === record.areaId) ? record : null;
  const read = editor.open?.areaId === null ? editor.open.read : null;
  const isRead = read !== null && hue.areasRead && !hue.isLoadingAreas;
  const choices = useMemo(
    () => (read === null ? [] : choicesOf(areas, read.rooms, hue.selectedAreaId, made)),
    [areas, read, made, hue.selectedAreaId],
  );

  const take = useStableCallback(async (choice: HueChoice) => {
    if (choice.blocked !== null || editor.busy !== null) return;
    setPressed(choice.key);
    making.current = null;
    if (choice.kind === "area") {
      if (made !== null && !(await editor.unmake(made.areaId))) return;
      light(choice.area.id);
      // The list of rooms was open for a new one.
      editor.close();
      return;
    }
    const { room } = choice;
    if (made !== null && made.roomId === room.roomId) {
      onLit();
      return;
    }
    const guessed = (read?.lights ?? []).filter(
      ({ serviceId, placeFrom }) => room.serviceIds.includes(serviceId) && placeFrom === HUE_AREA_PLACE_FROM.SPREAD,
    );
    making.current = { roomId: room.roomId, guessed: guessed.slice(0, LAMPS_ASKED) };
    editor.createRoom(room, made?.areaId ?? null);
  });

  useEffect(() => {
    if (!isRead || !mayTake.current) return;
    mayTake.current = false;
    const only = onlyChoice(choices);
    if (only !== null) void take(only);
  }, [isRead, choices, take]);

  return {
    editor,
    choices,
    isRead,
    isReading: (editor.isReading && editor.busy === null) || hue.isLoadingAreas,
    busy: editor.busy === null ? null : pressed,
    begin: useStableCallback((may: boolean, areasKnown = false) => {
      mayTake.current = may;
      setPressed(null);
      editor.startNew();
      if (!areasKnown) void hue.refreshAreas();
    }),
    leave: useStableCallback(() => {
      mayTake.current = false;
      if (editor.busy === null) editor.close();
    }),
    take: (choice) => void take(choice),
    guessed: made?.guessed ?? [],
    spots,
    place: (lamp, spot) => {
      if (made === null) return;
      const { areaId } = made;
      answers.current = answers.current
        .then(() => editor.moveLight(areaId, lamp.serviceId, spot))
        .then((isThere) => {
          if (isThere) setSpots((now) => ({ ...now, [lamp.serviceId]: spot }));
        });
    },
  };
}
