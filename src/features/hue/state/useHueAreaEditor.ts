import { useCallback, useEffect, useRef, useState } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import { HUE_RUNTIME_STATES, HUE_STATUS, type HueEntertainmentAreaSummary } from "@/shared/contracts/hue";
import {
  ALLOW_HUE_AREA_STATUS,
  CREATE_HUE_AREA_STATUS,
  DELETE_HUE_AREA_STATUS,
  HUE_AREA_PART,
  HUE_AREA_STREAMER,
  HUE_AREA_UNDO_OF,
  READ_HUE_AREA_STATUS,
  SAVE_HUE_AREA_STATUS,
  UNDO_HUE_AREA_STATUS,
  type HueAreaChangeResult,
  type HueAreaReadResult,
  type HueAreaRoom,
  type HueAreaSpot,
  type HueAreaState,
  type HueAreaUndo,
} from "@/shared/contracts/hueAreas";
import { parseCommandError } from "@/shared/contracts/status";
import { useUnfinishedWork } from "@/shared/lib/unfinishedWork";
import { useSharedSessionState } from "@/shared/lib/useSessionState";
import { useStableCallback } from "@/shared/lib/useStableCallback";

import {
  allowHueAreaChange,
  createHueArea,
  deleteHueArea,
  readHueArea,
  saveHueArea,
  undoHueAreaChange,
  type HueAreaBridge,
} from "../hueAreasApi";
import { hueAreaMoves } from "../hueAreaMoves";
import { listHueEntertainmentAreas } from "../hueOnboardingApi";
import {
  changeOf,
  channelsAtSpots,
  draftAgainst,
  lightsComeOrGo,
  newAreaOf,
  openDraft,
  type AreaDraft,
} from "../model/hueAreaDraft";
import {
  CREATE_SAYS,
  DELETE_SAYS,
  READ_SAYS,
  SAVE_SAYS,
  saysOf,
  UNDO_SAYS,
  type HueAreaMessage,
} from "../model/hueAreaMessage";
import { putPlacesBack, takeSavedPlaces, type PlaceBefore } from "../model/hueAreaPlaces";
import type { UseHueOnboardingResult } from "../model/onboardingTypes";

export type HueAreaBusy = "create" | "save" | "delete" | "undo";

export interface OpenArea {
  /** `null` for a new one. */
  areaId: string | null;
  /** Opened by the page, the bridge having none: there is nothing to go back to. */
  isFirst: boolean;
  /** `null` until the bridge has answered. */
  read: HueAreaReadResult | null;
  draft: AreaDraft | null;
  /** The user changed the draft. */
  isTouched: boolean;
  /** Lights that already follow a place picked here which the bridge did not take, as the room had them. */
  kept: PlaceBefore[];
}

/** The last change, while it can be taken back. */
export interface UndoOffer extends HueAreaUndo {
  /** `false` ⇒ the bridge went silent, and whether it was deleted at all is not known. */
  isSure: boolean;
  /** The area stands, so there is nothing to take back. Rust offers it until it has read that itself. */
  isMoot: boolean;
  bridgeId: string;
  /** Where the room had the lights that were moved. */
  before: PlaceBefore[];
  /** The area that was chosen when this one was made and took its place. */
  chosenBefore: string | null;
}

interface HueAreaEditorInput {
  hue: UseHueOnboardingResult;
  /** Paired, with no area chosen and nothing else to put right first. */
  isChoosing: boolean;
  /** Chooses an area and checks it. */
  pick: (areaId: string) => void;
  /** A new area's name where the bridge's rooms give none. */
  nameless: string;
}

export interface HueAreaEditor {
  open: OpenArea | null;
  busy: HueAreaBusy | null;
  /** The bridge is asked for the open area. */
  isReading: boolean;
  message: HueAreaMessage | null;
  /** A question waits beside the button that raised it. */
  asking: "save" | "delete" | null;
  undo: UndoOffer | null;
  /** This app streams to the open area, or is about to. */
  isLit: boolean;
  /** Lights come or go in it while it is lit: Hue is let go of for the save, and brought back. */
  pausesHue: boolean;
  /** What is being done now may have Hue off the area for a while. */
  isPausing: boolean;
  startNew: () => void;
  edit: (areaId: string) => void;
  close: () => void;
  readAgain: () => void;
  /** The places of the open area were taken or written here: reads it again and keeps what was changed in it. */
  refresh: () => void;
  rename: (name: string) => void;
  tick: (serviceId: string, isIn: boolean) => void;
  place: (serviceId: string, spot: HueAreaSpot) => void;
  create: () => void;
  /** Makes an area of the room and chooses it. `instead` is one made here before, which goes first. */
  createRoom: (room: HueAreaRoom, instead: string | null) => void;
  /** Takes an area made here out of the way: deletes it, unless somebody has changed it since. `false`: it is still
   *  in the way, and `message` says why. */
  unmake: (areaId: string) => Promise<boolean>;
  /** Moves one light of an area made here, which need not be open. `true`: it stands there. */
  moveLight: (areaId: string, serviceId: string, spot: HueAreaSpot) => Promise<boolean>;
  save: () => void;
  askToDelete: () => void;
  answer: (yes: boolean) => void;
  takeBack: () => void;
}

/** For a code whose own page says it, where that page is not. */
const NOT_SAID = saysOf(READ_SAYS, READ_HUE_AREA_STATUS.NOT_REACHED);

const areaIdsOf = (areas: readonly HueEntertainmentAreaSummary[]) => areas.map(({ id }) => id);

/** An answer that never came: the invoke itself broke, so what the command did is not known. */
function lost(error: unknown): HueAreaChangeResult<"HUE_AREA_OUTCOME_UNKNOWN"> {
  return {
    status: { code: "HUE_AREA_OUTCOME_UNKNOWN", message: "The command did not answer.", details: parseCommandError(error).message },
    area: null,
    areas: null,
    notSaved: [],
    undo: null,
    replacedAreaId: null,
  };
}

/**
 * Making, changing and deleting an entertainment area. The bridge is read when one is opened and nothing is
 * written before a press; what a press came to is what Rust's second read says. See docs/architecture/hue.md,
 * "Areas are changed from here".
 */
export function useHueAreaEditor({ hue, isChoosing, pick, nameless }: HueAreaEditorInput): HueAreaEditor {
  const [open, setOpen] = useState<OpenArea | null>(null);
  const [busy, setBusy] = useState<HueAreaBusy | null>(null);
  const [message, setMessage] = useState<HueAreaMessage | null>(null);
  const [asking, setAsking] = useState<"save" | "delete" | null>(null);
  // Outlives the page: the offer stands until the next change, and Rust says it only in answer to one.
  const [offer, setOffer] = useSharedSessionState<UndoOffer | null>("hue.areaUndo", null);

  const { selectedBridgeId, selectedAreaId, credentials, takeAreaAnswer, refreshChannels } = hue;
  const lastOffer = offer !== null && offer.bridgeId === selectedBridgeId ? offer : null;
  const undo = lastOffer?.isMoot ? null : lastOffer;
  const bridge: HueAreaBridge | null =
    hue.selectedBridge && credentials ? { bridgeIp: hue.selectedBridge.ip, username: credentials.username } : null;

  // The first area is opened by the page and offered again by the next one, until the user changes it.
  useUnfinishedWork(busy !== null || (open !== null && (!open.isFirst || open.isTouched)));

  // Another bridge, or none: what is open is not about it.
  const [bridgeId, setBridgeId] = useState(selectedBridgeId);
  if (bridgeId !== selectedBridgeId) {
    setBridgeId(selectedBridgeId);
    setOpen(null);
    setMessage(null);
    setAsking(null);
  }

  const runtimeState = hue.runtimeStatus?.state;
  const isStreaming = runtimeState !== undefined && runtimeState !== HUE_RUNTIME_STATES.IDLE && runtimeState !== HUE_RUNTIME_STATES.FAILED;
  const isLit = isStreaming && open !== null && open.areaId !== null && open.areaId === selectedAreaId;
  const change = open?.read && open.draft ? changeOf(open.read, open.draft) : null;
  const pausesHue = isLit && lightsComeOrGo(change);
  // Said for as long as it takes, though the runtime reads idle by then.
  const [isPausing, setIsPausing] = useState(false);

  /** That one and no other: with the last area gone the page has the first one open by then. */
  const closeArea = (areaId: string) => setOpen((now) => (now?.areaId === areaId ? null : now));

  // Each opening outdates the reads of the one before.
  const readRef = useRef(0);
  const [isReading, setIsReading] = useState(false);
  /** The areas made here as this page last wrote them: another revision is somebody else's. */
  const written = useRef(new Map<string, string>());
  /** The area whose lights this page moved on the bridge past the open draft, until it is read again: its new
   *  revision is not somebody else's. */
  const rewritten = useRef<string | null>(null);
  const readArea = useStableCallback(async (areaId: string | null, keep: AreaDraft | null): Promise<HueAreaReadResult | null> => {
    if (bridge === null) return null;
    const mine = ++readRef.current;
    setIsReading(true);
    let read: HueAreaReadResult;
    try {
      read = await readHueArea(bridge, areaId);
    } catch (error) {
      const status = { code: READ_HUE_AREA_STATUS.NOT_REACHED, message: "The command did not answer.", details: parseCommandError(error).message };
      read = { status, area: null, lights: [], rooms: [], suggestedName: null, areaIds: [] };
    }
    if (mine !== readRef.current) return null;
    setIsReading(false);
    const { code, details } = read.status;
    if (code === READ_HUE_AREA_STATUS.READ) {
      // Every pick is kept: the bridge may have the light there, and the room somewhere else.
      const kept = (draft: AreaDraft) => ({ ...draftAgainst(read, draft), spots: draft.spots });
      // As it is by now: what was changed while the bridge was asked is kept as well.
      setOpen((now) => (now && now.areaId === areaId ? { ...now, read, draft: keep ? kept(now.draft ?? keep) : openDraft(read, nameless) } : now));
      if (areaId === rewritten.current) rewritten.current = null;
      return read;
    }
    console.warn(`[LumaSync] Hue area not read (${code}): ${details ?? read.status.message}`);
    takeAreaAnswer({ ...read.status, areas: null });
    setMessage(saysOf(READ_SAYS, code));
    if (code === READ_HUE_AREA_STATUS.GONE && areaId !== null) {
      closeArea(areaId);
      void hue.refreshAreas();
    }
    return null;
  });

  const openArea = useCallback(
    (areaId: string | null, isFirst: boolean) => {
      setMessage(null);
      setAsking(null);
      setOpen({ areaId, isFirst, read: null, draft: null, isTouched: false, kept: [] });
      void readArea(areaId, null);
    },
    [readArea],
  );

  // A bridge without an area: the page is the area to be made.
  const hasNone = isChoosing && hue.areasRead && hue.areaGroups.length === 0;
  const openFirst = useStableCallback(() => {
    const kept = message;
    openArea(null, true);
    // What was said brought the page here: the last area is gone, or its making was undone.
    setMessage(kept?.wayOut === "readAgain" ? null : kept);
  });
  const isFirstOpen = open?.isFirst === true;
  const isFirstRead = isFirstOpen && open.read !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a read that failed waits for the way out in its line.
  useEffect(() => {
    if (hasNone && !isFirstRead) openFirst();
  }, [hasNone, openFirst]);
  if (isFirstOpen && !hasNone && hue.areaGroups.length > 0) setOpen(null);

  const close = useCallback(() => {
    readRef.current += 1;
    setIsReading(false);
    setOpen(null);
    setAsking(null);
    setMessage(null);
  }, []);

  const editDraft = useCallback((edit: (draft: AreaDraft) => AreaDraft) => {
    setOpen((now) => (now?.draft ? { ...now, draft: edit(now.draft), isTouched: true } : now));
    // What was said was about the draft as it was sent.
    setMessage(null);
  }, []);

  /** What Rust can take back now, whatever the command came to. `more` is of the step this very press made:
   *  one that came to nothing gets the step before it again. */
  const takeUndo = (now: HueAreaUndo | null, more: Partial<UndoOffer> = {}) => {
    if (now === null || selectedBridgeId === null) {
      setOffer(null);
      return;
    }
    const known = lastOffer?.id === now.id ? lastOffer : null;
    setOffer({ isSure: true, isMoot: false, before: [], chosenBefore: null, ...known, ...now, bridgeId: selectedBridgeId, ...more });
  };

  /** What was done, where no line that takes it back says so. */
  const done = (what: "create" | "edit" | "delete", name: string, now: HueAreaUndo | null): HueAreaMessage | null =>
    now === null ? { text: `hue:areaEdit.done.${what}`, name, isGood: true } : null;

  const logged = (what: string, { status }: HueAreaChangeResult<string>) => {
    if (status.details) console.warn(`[LumaSync] Hue area, ${what} (${status.code}): ${status.details}`);
  };

  /** The room's own copy: what is lit follows it, and the next read of the area is held against it. */
  const keepPlaces = async (write: Parameters<typeof shellStore.update>[0]) => {
    try {
      await shellStore.update(write);
    } catch (error) {
      console.error(`[LumaSync] The area's places were not kept in the room: ${parseCommandError(error).message}`);
    }
    // Not waited for: the page may be gone by then, and what was changed is known.
    void refreshChannels();
  };

  const keepSaved = async (
    area: HueAreaState,
    picked: readonly string[],
    notTaken: boolean,
    { read, draft }: Partial<Pick<OpenArea, "read" | "draft">> = open ?? {},
  ): Promise<PlaceBefore[]> => {
    const at = notTaken && read && draft ? channelsAtSpots(area.channels, read.lights, draft.spots) : area.channels;
    let before: PlaceBefore[] = [];
    await keepPlaces((stored) => {
      const taken = takeSavedPlaces(stored, area, picked, at);
      const first = (now: PlaceBefore) => open?.kept.find(({ was }) => was.lightKey === now.was.lightKey)?.was ?? now.was;
      before = taken.before.map((now) => ({ ...now, was: first(now) }));
      return Object.keys(taken.write).length > 0 ? taken.write : null;
    });
    return before;
  };

  /** The areas there are, asked for again after an answer that did not say; `null` while the bridge is silent. */
  const listAgain = async (): Promise<HueEntertainmentAreaSummary[] | null> => {
    if (bridge === null) return null;
    try {
      const { status, areas } = await listHueEntertainmentAreas(bridge.bridgeIp, bridge.username);
      const isClean = status.code === HUE_STATUS.AREA_LIST_OK || status.code === HUE_STATUS.AREA_LIST_EMPTY;
      takeAreaAnswer({ ...status, areas: isClean ? areas : null });
      return isClean ? areas : null;
    } catch (error) {
      console.warn(`[LumaSync] Hue areas not listed again: ${parseCommandError(error).message}`);
      return null;
    }
  };

  // Not `busy`, which a press right after the last one can still find as it was.
  const running = useRef(false);
  const run = async (what: HueAreaBusy, work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    const undoesLit = undo?.of === HUE_AREA_UNDO_OF.EDIT && isStreaming && undo.areaId === selectedAreaId;
    setIsPausing(what === "save" ? pausesHue : what === "undo" && undoesLit);
    setBusy(what);
    setMessage(null);
    try {
      await work();
    } finally {
      running.current = false;
      setBusy(null);
      setIsPausing(false);
    }
  };

  // ── New ───────────────────────────────────────────────────────────────

  /** `takesOver`: it is chosen also where another one is lit. */
  const make = async (read: HueAreaReadResult, wanted: AreaDraft, { isFirst, takesOver }: { isFirst: boolean; takesOver: boolean }) => {
    if (bridge === null) return;
    const draft = newAreaOf(read, wanted);
    const result = await createHueArea(bridge, draft, read.areaIds).catch(lost);
    logged("create", result);
    const { code } = result.status;
    const chosenBefore = takesOver ? null : selectedAreaId;
    takeUndo(result.undo, result.area ? { chosenBefore } : {});
    takeAreaAnswer({ ...result.status, areas: result.areas });

    const chosen = (areaId: string) => {
      setOpen(null);
      // The lit area stays as it is; the line under it offers the new one.
      if (!(isStreaming && chosenBefore !== null)) pick(areaId);
    };
    const isUnseen = ({ id }: { id: string }) => !read.areaIds.includes(id);
    if (result.area) written.current.set(result.area.id, result.area.revision);
    if (result.area && (code === CREATE_HUE_AREA_STATUS.CREATED || code === CREATE_HUE_AREA_STATUS.IN_PART)) {
      chosen(result.area.id);
      setMessage(
        code === CREATE_HUE_AREA_STATUS.CREATED
          ? done("create", result.area.name, result.undo)
          : saysOf(CREATE_SAYS, code, { name: result.area.name, parts: result.notSaved }),
      );
      return;
    }
    if (code === CREATE_HUE_AREA_STATUS.LIST_CHANGED) {
      const appeared = (result.areas ?? []).filter(isUnseen);
      setMessage(saysOf(CREATE_SAYS, code, { name: appeared.map(({ name }) => name).join(", ") }));
      const [only] = appeared;
      if (isFirst && chosenBefore === null && only && appeared.length === 1) pick(only.id);
      // The next press makes it all the same: the user has seen the other one by then.
      else setOpen((now) => now && { ...now, read: { ...read, areaIds: areaIdsOf(result.areas ?? []) } });
      return;
    }
    if (code === CREATE_HUE_AREA_STATUS.UNKNOWN) {
      const areas = await listAgain();
      const alike = areas?.find((area) => isUnseen(area) && area.name === draft.name);
      const there = alike ? await readHueArea(bridge, alike.id).catch(() => null) : null;
      const wants = new Set(draft.lights.map(({ serviceId }) => serviceId));
      const held = there?.lights.filter(({ inArea }) => inArea) ?? [];
      if (there?.area && held.length === wants.size && held.every(({ serviceId }) => wants.has(serviceId))) {
        written.current.set(there.area.id, there.area.revision);
        // Rust did not see its own write land, so it does not know the area for ours.
        await allow(there.area);
        chosen(there.area.id);
        setMessage({ text: "hue:areaEdit.done.create", name: there.area.name, isGood: true });
        return;
      }
      if (there?.area) {
        // Somebody made one of that name meanwhile. The next press makes ours beside it.
        setMessage(saysOf(CREATE_SAYS, CREATE_HUE_AREA_STATUS.LIST_CHANGED, { name: there.area.name }));
        setOpen((now) => now && { ...now, read: { ...read, areaIds: areaIdsOf(areas ?? []) } });
        return;
      }
      const isKnown = areas !== null && alike === undefined;
      setMessage(saysOf(CREATE_SAYS, isKnown ? CREATE_HUE_AREA_STATUS.NOT_REACHED : code));
      return;
    }
    setMessage(saysOf(CREATE_SAYS, code));
  };

  const create = useStableCallback(() =>
    run("create", async () => {
      if (open?.read && open.draft) await make(open.read, open.draft, { isFirst: open.isFirst, takesOver: false });
    }),
  );

  const deleteMade = async (areaId: string): Promise<boolean> => {
    if (bridge === null) return false;
    const revision = written.current.get(areaId);
    // Not written here, so not ours to delete.
    if (revision === undefined) return true;
    const result = await deleteHueArea(bridge, areaId, revision).catch(lost);
    logged("delete", result);
    takeAreaAnswer({ ...result.status, areas: result.areas });
    const { code } = result.status;
    if (code === DELETE_HUE_AREA_STATUS.UNKNOWN) {
      const areas = await listAgain();
      const isGone = areas !== null && areas.every(({ id }) => id !== areaId);
      takeUndo(result.undo, isGone ? {} : { isSure: areas !== null, isMoot: areas !== null });
      if (isGone) return true;
      setMessage(saysOf(DELETE_SAYS, areas === null ? code : DELETE_HUE_AREA_STATUS.NOT_REACHED));
      return false;
    }
    takeUndo(result.undo);
    switch (code) {
      case DELETE_HUE_AREA_STATUS.DELETED:
      case DELETE_HUE_AREA_STATUS.GONE:
        return true;
      case DELETE_HUE_AREA_STATUS.CHANGED_ELSEWHERE:
      case DELETE_HUE_AREA_STATUS.ASK_FIRST:
        // Somebody has worked on it since: it stays beside the next one.
        written.current.delete(areaId);
        return true;
    }
    setMessage(saysOf(DELETE_SAYS, code) ?? NOT_SAID);
    return false;
  };
  const unmake = useStableCallback(async (areaId: string) => {
    let isGone = false;
    await run("delete", async () => {
      isGone = await deleteMade(areaId);
    });
    return isGone;
  });

  const createRoom = useStableCallback((room: HueAreaRoom, instead: string | null) =>
    run("create", async () => {
      let read = open?.read ?? null;
      let from: HueAreaRoom | undefined = room;
      if (instead !== null) {
        if (!(await deleteMade(instead))) return;
        // Names that were taken are free by now, and the list is another one.
        read = await readArea(null, null);
        // It says itself why it was not read.
        if (read === null) return;
        from = read.rooms.find(({ roomId }) => roomId === room.roomId);
      }
      if (read === null || from === undefined || from.lightCount === 0) {
        setMessage(saysOf(CREATE_SAYS, CREATE_HUE_AREA_STATUS.REFUSED));
        return;
      }
      const draft: AreaDraft = { name: from.areaName ?? nameless, ticked: new Set(from.serviceIds), spots: new Map() };
      await make(read, draft, { isFirst: false, takesOver: true });
    }),
  );

  // ── Save ──────────────────────────────────────────────────────────────

  const send = async ({ read, draft }: Partial<Pick<OpenArea, "read" | "draft">> = open ?? {}): Promise<boolean> => {
    if (bridge === null || !read?.area || !draft) return false;
    const { area } = read;
    const wanted = changeOf(read, draft);
    if (wanted === null) {
      closeArea(area.id);
      return true;
    }
    // One that is added without a spot goes where the room last had it, if it ever did.
    const picked = [...(wanted.moved ?? []), ...(wanted.added ?? [])].flatMap(({ serviceId, spot }) => (spot ? [serviceId] : []));
    const result = await saveHueArea(bridge, area.id, area.revision, wanted).catch(lost);
    logged("save", result);
    const { code } = result.status;
    takeAreaAnswer({ ...result.status, areas: result.areas });

    // The bridge changes no places while it streams, but the lights are ours to send: they go there. With
    // lights that come or go it was not streaming, and what it refused then is refused.
    const isKeptHere =
      result.notSaved.includes(HUE_AREA_PART.PLACES) && result.area?.streamer === HUE_AREA_STREAMER.OURS && !lightsComeOrGo(wanted);
    const hasLanded = code === SAVE_HUE_AREA_STATUS.SAVED || code === SAVE_HUE_AREA_STATUS.IN_PART;
    if (result.area && (hasLanded || isKeptHere)) {
      if (written.current.has(area.id)) written.current.set(area.id, result.area.revision);
      const before = await keepSaved(result.area, isKeptHere || !result.notSaved.includes(HUE_AREA_PART.PLACES) ? picked : [], isKeptHere, { read, draft });
      takeUndo(result.undo, hasLanded ? { before } : {});
      if (isKeptHere && result.notSaved.some((part) => part !== HUE_AREA_PART.PLACES)) {
        const now = hasLanded ? { ...read, area: result.area } : read;
        setOpen((shown) => (shown?.areaId === area.id ? { ...shown, read: now, kept: before } : shown));
        setMessage({ text: "hue:areaEdit.says.notTakenButLit", parts: result.notSaved, code });
        return true;
      }
      closeArea(area.id);
      if (isKeptHere) setMessage({ text: "hue:areaEdit.says.placesHere", isGood: true, code });
      else if (code === SAVE_HUE_AREA_STATUS.SAVED) setMessage(done("edit", result.area.name, result.undo));
      else setMessage(saysOf(SAVE_SAYS, SAVE_HUE_AREA_STATUS.IN_PART, { name: result.area.name, parts: result.notSaved }));
      return isKeptHere || !result.notSaved.includes(HUE_AREA_PART.PLACES);
    }
    takeUndo(result.undo);
    switch (code) {
      case SAVE_HUE_AREA_STATUS.ASK_FIRST:
        setAsking("save");
        return false;
      case SAVE_HUE_AREA_STATUS.NOTHING_TO_SAVE:
        closeArea(area.id);
        // The bridge has the light there already; the room, which the lights follow, may not.
        if (result.area && picked.length > 0) {
          await keepSaved(result.area, picked, false);
          setMessage({ text: "hue:areaEdit.done.places", isGood: true });
          return true;
        }
        break;
      case SAVE_HUE_AREA_STATUS.GONE:
        closeArea(area.id);
        break;
      case SAVE_HUE_AREA_STATUS.CHANGED_ELSEWHERE:
        if ((await readArea(area.id, rewritten.current === area.id ? draft : null)) === null) return false;
        break;
      case SAVE_HUE_AREA_STATUS.UNKNOWN: {
        const now = await readArea(area.id, draft);
        if (now === null) break;
        if (now.area && changeOf(now, draftAgainst(now, draft)) === null) {
          await keepSaved(now.area, picked, false);
          closeArea(area.id);
          setMessage({ text: "hue:areaEdit.done.edit", name: now.area.name, isGood: true });
          return true;
        }
        setMessage(saysOf(SAVE_SAYS, SAVE_HUE_AREA_STATUS.NOT_REACHED));
        return false;
      }
    }
    setMessage(saysOf(SAVE_SAYS, code));
    return false;
  };
  const save = useStableCallback(() =>
    run("save", async () => {
      await send();
    }),
  );

  const moveLight = useStableCallback(async (areaId: string, serviceId: string, spot: HueAreaSpot): Promise<boolean> => {
    let isThere = false;
    await run("save", async () => {
      if (bridge === null) return;
      const read = await readHueArea(bridge, areaId).catch(() => null);
      if (!read?.area?.mayChange) {
        setMessage(read?.area ? saysOf(SAVE_SAYS, SAVE_HUE_AREA_STATUS.REFUSED) : NOT_SAID);
        return;
      }
      isThere = await send({ read, draft: { ...openDraft(read, nameless), spots: new Map([[serviceId, spot]]) } });
      if (!isThere) setMessage((said) => said ?? NOT_SAID);
    });
    return isThere;
  });

  // ── Delete ────────────────────────────────────────────────────────────

  /** By the file, which Rust has written meanwhile, and not over a choice made since. */
  const chooseAgain = async (areaId: string) => {
    try {
      if (!(await shellStore.load()).lastHueAreaId) hue.selectArea(areaId);
    } catch (error) {
      console.error(`[LumaSync] The Hue area was not chosen again: ${parseCommandError(error).message}`);
    }
  };

  const remove = async () => {
    const area = open?.read?.area;
    if (bridge === null || !area) return;
    const wasChosen = selectedAreaId === area.id;
    const result = await deleteHueArea(bridge, area.id, area.revision).catch(lost);
    logged("delete", result);
    const { code } = result.status;
    takeAreaAnswer({ ...result.status, areas: result.areas });
    if (code === DELETE_HUE_AREA_STATUS.UNKNOWN) {
      const areas = await listAgain();
      const isThere = areas?.some(({ id }) => id === area.id) ?? false;
      if (!isThere) {
        takeUndo(result.undo, { isSure: areas !== null });
        closeArea(area.id);
        // Without a copy to make it from, there is only what the read says.
        if (result.undo === null) setMessage({ text: areas === null ? "hue:areaEdit.done.deleteUnknown" : "hue:areaEdit.done.delete", name: area.name, isGood: areas !== null });
        return;
      }
      // It stands, and nothing is to be taken back but the choice, which went before the delete.
      takeUndo(result.undo, { isMoot: true });
      if (wasChosen) await chooseAgain(area.id);
      await readArea(area.id, open?.draft ?? null);
      setMessage({ text: "hue:areaEdit.says.notDeleted", name: area.name, code });
      return;
    }
    takeUndo(result.undo);
    switch (code) {
      case DELETE_HUE_AREA_STATUS.DELETED:
        closeArea(area.id);
        setMessage(done("delete", area.name, result.undo));
        return;
      case DELETE_HUE_AREA_STATUS.GONE:
        closeArea(area.id);
        break;
      case DELETE_HUE_AREA_STATUS.ASK_FIRST:
        // The question says whose area it is once the page knows.
        setOpen((now) => (now?.read?.area ? { ...now, read: { ...now.read, area: { ...now.read.area, mayChange: false } } } : now));
        setAsking("delete");
        return;
      case DELETE_HUE_AREA_STATUS.CHANGED_ELSEWHERE:
        if ((await readArea(area.id, null)) === null) return;
        break;
    }
    setMessage(saysOf(DELETE_SAYS, code));
  };

  /** The user's yes to changing an area that was not made here. */
  const allow = async (area: HueAreaState): Promise<boolean> => {
    if (area.mayChange) return true;
    try {
      const { code, details } = await allowHueAreaChange(area.id);
      if (code === ALLOW_HUE_AREA_STATUS.ALLOWED) return true;
      console.warn(`[LumaSync] Hue area not allowed (${code}): ${details ?? ""}`);
    } catch (error) {
      console.warn(`[LumaSync] Hue area not allowed: ${parseCommandError(error).message}`);
    }
    setMessage({ text: "hue:areaEdit.says.answerNotKept", code: ALLOW_HUE_AREA_STATUS.NOT_KEPT });
    return false;
  };

  const answer = useStableCallback((yes: boolean) => {
    const asked = asking;
    setAsking(null);
    const area = open?.read?.area;
    if (!yes || asked === null || !area) return;
    void run(asked, async () => {
      if (!(await allow(asked === "save" ? { ...area, mayChange: false } : area))) return;
      await (asked === "save" ? send() : remove());
    });
  });

  // ── Undo ──────────────────────────────────────────────────────────────

  const takeBack = useStableCallback(() =>
    run("undo", async () => {
      if (bridge === null || undo === null) return;
      const { id, of, areaName, areaId, before, chosenBefore } = undo;
      const result = await undoHueAreaChange(bridge, id).catch(lost);
      logged("undo", result);
      const { code } = result.status;
      takeAreaAnswer({ ...result.status, areas: result.areas });
      takeUndo(result.undo);
      const { area, replacedAreaId } = result;
      if (area && replacedAreaId) hueAreaMoves.emit({ from: replacedAreaId, to: area.id });
      const isBack = code === UNDO_HUE_AREA_STATUS.UNDONE || code === UNDO_HUE_AREA_STATUS.IN_PART;
      // The numbers of an area made again are its own, so they are taken over with it.
      if (area && isBack && of !== HUE_AREA_UNDO_OF.CREATE) await keepPlaces((stored) => putPlacesBack(stored, area, of === HUE_AREA_UNDO_OF.EDIT ? before : []));
      if (isBack && of === HUE_AREA_UNDO_OF.CREATE && selectedAreaId === areaId && chosenBefore !== null && result.areas?.some((one) => one.id === chosenBefore)) {
        pick(chosenBefore);
      }
      if (code === UNDO_HUE_AREA_STATUS.UNDONE) setMessage({ text: `hue:areaEdit.undone.${of}`, name: areaName, isGood: true });
      else if (code === UNDO_HUE_AREA_STATUS.IN_PART) {
        const text = of === HUE_AREA_UNDO_OF.EDIT ? "hue:areaEdit.says.undoneInPart.edit" : "hue:areaEdit.says.undoneInPart.delete";
        setMessage({ text, name: areaName, parts: result.notSaved, code });
      } else setMessage(saysOf(UNDO_SAYS, code, { name: areaName }));
    }),
  );

  return {
    open,
    busy,
    isReading,
    message,
    asking,
    undo,
    isLit,
    pausesHue: pausesHue || (isPausing && busy === "save"),
    isPausing,
    startNew: useCallback(() => openArea(null, false), [openArea]),
    edit: useCallback((areaId: string) => openArea(areaId, false), [openArea]),
    close,
    readAgain: useStableCallback(() => open && openArea(open.areaId, open.isFirst)),
    refresh: useStableCallback(() => {
      if (open === null) return;
      rewritten.current = open.areaId;
      void readArea(open.areaId, open.draft);
    }),
    rename: useCallback((name: string) => editDraft((draft) => ({ ...draft, name })), [editDraft]),
    tick: useCallback(
      (serviceId: string, isIn: boolean) =>
        editDraft((draft) => {
          const ticked = new Set(draft.ticked);
          if (isIn) ticked.add(serviceId);
          else ticked.delete(serviceId);
          return { ...draft, ticked };
        }),
      [editDraft],
    ),
    place: useCallback(
      (serviceId: string, spot: HueAreaSpot) => editDraft((draft) => ({ ...draft, spots: new Map(draft.spots).set(serviceId, spot) })),
      [editDraft],
    ),
    create,
    createRoom,
    unmake,
    moveLight,
    save,
    askToDelete: useCallback(() => {
      setMessage(null);
      setAsking("delete");
    }, []),
    answer,
    takeBack,
  };
}
