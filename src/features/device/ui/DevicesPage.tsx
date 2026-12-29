import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useHueOffBehavior } from "@/features/hue/state/useHueOffBehavior";
import { useHuePlacements } from "@/features/hue/state/useHuePlacements";
import { useHueOnboarding } from "@/features/hue/useHueOnboarding";
import { HuePage, type HuePageProps } from "@/features/hue/ui/HuePage";
import { useOptionalLightingState, type LightingControlState } from "@/features/mode/state/lightingControl";
import { HUE_FORGET_STATUS, type HueForgetStatus } from "@/shared/contracts/hue";
import { useUnfinishedWork } from "@/shared/lib/unfinishedWork";
import { useSessionState } from "@/shared/lib/useSessionState";
import { Rail } from "@/shared/ui/Rail/Rail";
import { RowNote } from "@/shared/ui/SettingRow/SettingRow";
import { lightViewOf } from "@/features/lights/model/lightState";
import { lightsStore, sameRows, useFoundLights, useLightRows } from "@/features/lights/state/lightsStore";
import { LIGHT_BRAND, LIGHT_REASON, type LightId, type LightRow } from "@/shared/contracts/lights";
import { retryOneLight } from "@/features/lights/state/lightCommands";
import { LIGHTING_MODE_KIND } from "@/shared/contracts/mode";
import type { DeviceCategory, DeviceCategoryRequest } from "../model/deviceCategories";
import { isStripRow, portOf, primaryStripRow } from "@/features/lights/model/stripRows";
import { categoryOfEntry, deviceRailEntries, entryForCategory, type DeviceRailEntry } from "../model/deviceRail";
import { railItem, stripName } from "./deviceRailRows";
import { ColorCorrectionRow } from "./ColorCorrectionRow";
import { BrandLightPage, isBrandLight } from "./BrandLightPage";
import { StripPage } from "./StripPage";
import { UnknownStripPage } from "./UnknownStripPage";
import { WledStripPage } from "./WledStripPage";
import { useListColours } from "@/features/looks/state/liveColours";
import { useRowLook } from "@/features/looks/state/useLooks";
import { LookMark } from "@/features/looks/ui/LookMark";
import { useLightAdding } from "../state/useLightAdding";
import { useSerialPorts } from "../useSerialPorts";
import { AddLight } from "@/features/setup/ui/AddLight";
import { HueNoteLine } from "@/features/hue/ui/HueBridgeRow";
import styles from "./DevicesPage.module.css";

/** The strip LED Setup lays out, as Devices knows it. */
export interface LedSetupTarget {
  /** `null` with no strip saved yet: the first layout makes one. */
  strip: LightRow | null;
  /** Its name on the rail, for the way back. */
  name: string;
  /** The strip a setting with no strip named applies to. */
  primary: boolean;
  /** Its serial port, when it has one. */
  port: string | null;
}

export interface DevicesPageProps {
  /**
   * Deep-link the user from the "Paired strips" sub-card
   * back to the Room Map editor where the strip's placement and LED
   * count live. Inert when omitted.
   */
  onNavigateToRoomMap?: () => void;
  /** Opens LED Setup on strip `stripId`, where its layout is drawn. */
  onNavigateToLedSetup?: (stripId: string) => void;
  /** The captured display, named when there is more than one; each strip's Layout row shows it. */
  capturedDisplay?: string | null;
  /** LED Setup, open over the page on a strip; `null` while it is not. */
  ledSetup?: { stripId: string | null } | null;
  /** Draws LED Setup for the strip it is open on. Handed in: Devices knows the strip, not the editor. */
  renderLedSetup?: (target: LedSetupTarget) => ReactNode;
  /** The strip LED Setup was open on is no longer saved: it closes, its draft has nowhere to go. */
  onLedSetupStripGone?: () => void;
  /** One light on or off, by its id: each strip's page has its switch. */
  onSwitchLight: (light: Pick<LightRow, "id">, on: boolean) => Promise<void>;
  /** Forwarded to the Hue page; see `HuePageProps.onStopHue`. */
  onStopHue: () => Promise<void>;
  /** Opens a category from outside, e.g. a notice's "Devices" action for Hue. */
  categoryRequest?: DeviceCategoryRequest | null;
  /** The category on view and the strip whose page it is, and `null` on unmount; the shell's notices defer to it. */
  onVisibleCategoryChange?: (category: DeviceCategory | null, stripId?: string) => void;
}

const selectLightingOff = (state: LightingControlState | null) => state?.lightingMode.kind === LIGHTING_MODE_KIND.OFF;
const selectHueLeftOut = (state: LightingControlState | null) => state?.hueHeldOutReason ?? null;
const everyRow = (rows: readonly LightRow[] | null) => rows;
const selectHue = (rows: readonly LightRow[] | null) => {
  const hue = rows?.find(({ brand }) => brand === LIGHT_BRAND.HUE);
  return hue ? { id: hue.id, on: hue.on, view: lightViewOf(hue) } : null;
};

/** The Hue page beside the running mode, read here so a mode change re-renders this page and not the rail
 *  or an open LED Setup. */
function LitHuePage({ onSwitchLight, ...props }: Omit<HuePageProps, "lightingOff" | "leftOutReason" | "light" | "onRestartHue"> &
  Pick<DevicesPageProps, "onSwitchLight">) {
  const lightingOff = useOptionalLightingState(selectLightingOff);
  const leftOutReason = useOptionalLightingState(selectHueLeftOut);
  const hue = useLightRows(selectHue, sameRows);
  // One that is off is not tried: the press asks for it, so it is switched on, which starts it.
  const restart = useCallback(async () => {
    if (hue === null) return;
    if (hue.on) await retryOneLight(hue.id);
    else await onSwitchLight(hue, true);
  }, [hue, onSwitchLight]);
  return <HuePage {...props} onRestartHue={restart} lightingOff={lightingOff} leftOutReason={leftOutReason} light={hue?.view ?? null} />;
}

/** With its state as a dot, as the row would have without the picture. */
function RailLook({ light }: { light: LightRow }) {
  return <LookMark look={useRowLook(light).look} colour={light.id} tone={lightViewOf(light).tone} />;
}

export function DevicesPage({
  onNavigateToRoomMap,
  onNavigateToLedSetup,
  ledSetup = null,
  renderLedSetup,
  onLedSetupStripGone,
  capturedDisplay = null,
  onSwitchLight,
  onStopHue,
  categoryRequest = null,
  onVisibleCategoryChange,
}: DevicesPageProps) {
  const { t } = useTranslation();
  useListColours(ledSetup === null);

  // Mounted once and handed to the children whole: `useHueOnboarding` composes
  // the polling loops, so a second mount doubles the traffic to the bridge.
  const hue = useHueOnboarding();
  useUnfinishedWork(hue.isPairing);
  const serial = useSerialPorts();

  const { selectedAreaId } = hue;
  const huePlacements = useHuePlacements(selectedAreaId);
  const [hueOffBehavior, chooseHueOffBehavior] = useHueOffBehavior();

  // -------------------------------------------------------------------------
  // The rail: one row per device
  // -------------------------------------------------------------------------
  // Rust's list, which the shell follows for the whole session: a return opens on the rows as they are.
  const lights = useLightRows(everyRow, sameRows);
  const found = useFoundLights();

  const entries: DeviceRailEntry[] | null =
    lights === null
      ? null
      : deviceRailEntries({
          lights,
          found,
          // A bridge has a row once it is paired; before that it is something found.
          bridge: hue.credentials !== null && hue.selectedBridgeId !== null ? { name: hue.selectedBridge?.name ?? null } : null,
        });

  // A deep link wins once; after that the row the user last chose stays, until a restart.
  const [storedEntry, setStoredEntry] = useSessionState<string | null>("devices.entry", null);
  const [handledRequest, setHandledRequest] = useSessionState<number | null>("devices.handledRequest", null);
  if (entries !== null && categoryRequest !== null && categoryRequest.nonce !== handledRequest) {
    setHandledRequest(categoryRequest.nonce);
    setStoredEntry(entryForCategory(entries, categoryRequest.category, categoryRequest.stripId));
  }
  // Its page is about the bridge that is shown. Let go of, that is found and connected on the page that adds a light.
  const [bridgeSeen, setBridgeSeen] = useState(false);
  if (!bridgeSeen && hue.selectedBridgeId !== null) setBridgeSeen(true);
  if (bridgeSeen && hue.selectedBridgeId === null && storedEntry === "hue") setStoredEntry("add");
  // A row that went away (a strip forgotten) falls back to the first strip.
  const activeEntry: DeviceRailEntry | null =
    entries === null
      ? null
      : (entries.find((entry) => entry.id === storedEntry) ??
        entries.find((entry) => entry.id === entryForCategory(entries, "strips")) ??
        null);
  const activeCategory: DeviceCategory = activeEntry ? categoryOfEntry(activeEntry) : "strips";
  const activeId = activeEntry?.id ?? null;
  // The strip that is being given another device, on the page that adds one.
  const [changing, setChanging] = useState<LightId | null>(null);
  // A strip that was just added is its page, with LED Setup over it where nobody has said how many LEDs it has.
  const openAdded = useCallback(
    (id: LightId, wasThere = false) => {
      setChanging(null);
      const light = lightsStore.store.get().snapshot?.lights.find((row) => row.id === id);
      // One of another brand is lit in the list, where the next is added.
      if (light !== undefined && !isStripRow(light) && !wasThere) return;
      setStoredEntry(`strip:${id}`);
      if (light?.layout === null && isStripRow(light)) onNavigateToLedSetup?.(id);
    },
    [setStoredEntry, onNavigateToLedSetup],
  );
  const adding = useLightAdding(openAdded);
  // The page of a forgotten bridge is gone with it, so the page that adds one says what became of it.
  const [forgotten, setForgotten] = useState<HueForgetStatus | null>(null);
  const selectEntry = (id: string) => {
    setStoredEntry(id);
    setChanging(null);
    setForgotten(null);
    adding.stayHere();
  };
  const showForgotten = useCallback(
    (result: HueForgetStatus) => {
      setForgotten(result);
      setStoredEntry("add");
    },
    [setStoredEntry],
  );
  const openHue = useCallback(() => setStoredEntry("hue"), [setStoredEntry]);

  // Layout effects, so a notice this page already shows is gone before paint.
  const activeStripId = activeEntry?.kind === "strip" ? activeEntry.light.id : null;
  useLayoutEffect(() => {
    if (activeStripId === null) onVisibleCategoryChange?.(activeCategory);
    else onVisibleCategoryChange?.(activeCategory, activeStripId);
  }, [activeCategory, activeStripId, onVisibleCategoryChange]);
  useLayoutEffect(() => () => onVisibleCategoryChange?.(null), [onVisibleCategoryChange]);

  // One scroller serves every row's page — they only toggle `hidden` — so the
  // offset carries over and a taller page opens past its own heading.
  const mainScrollRef = useRef<HTMLDivElement | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: activeId is the trigger that resets the shared scroller
  useEffect(() => {
    const main = mainScrollRef.current;
    if (main) main.scrollTop = 0;
  }, [activeId]);
  // The page that had the focus can be gone or changed for another: a light was forgotten, or its device.
  const pageRef = useRef<HTMLDivElement | null>(null);
  const shownPage = activeEntry && `${activeEntry.id}:${activeEntry.kind === "strip" && activeEntry.light.reason === LIGHT_REASON.NO_DEVICE}`;
  const lastPage = useRef(shownPage);
  useEffect(() => {
    const last = lastPage.current;
    lastPage.current = shownPage;
    if (last === null || last === shownPage) return;
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body && focused.closest("[hidden]") === null) return;
    pageRef.current?.querySelector<HTMLElement>('nav [aria-current="page"]')?.focus();
  }, [shownPage]);
  const primary = lights && primaryStripRow(lights);
  const showsHue = activeEntry?.kind === "hue";

  // With no strip named, the strip a layout with no strip named applies to; none before the first.
  const editedStrip =
    ledSetup === null || lights === null
      ? null
      : ledSetup.stripId === null
        ? primary
        : (lights.find((light) => light.id === ledSetup.stripId) ?? null);
  // Not the "no strip yet" of a first layout, which would lay out another one: forgotten while open.
  const editedGone = ledSetup !== null && ledSetup.stripId !== null && lights !== null && editedStrip === null;
  useEffect(() => {
    if (editedGone) onLedSetupStripGone?.();
  }, [editedGone, onLedSetupStripGone]);
  const editedEntry = entries?.find((entry) => entry.kind === "strip" && entry.light.id === editedStrip?.id);
  // Back from LED Setup lands on the strip it laid out.
  const editedEntryId = editedEntry?.id ?? null;
  const [returnedTo, setReturnedTo] = useState<string | null>(null);
  if (editedEntryId !== null && editedEntryId !== returnedTo) {
    setReturnedTo(editedEntryId);
    setStoredEntry(editedEntryId);
  } else if (ledSetup === null && returnedTo !== null) {
    setReturnedTo(null);
  }
  const editor =
    ledSetup !== null && lights !== null && renderLedSetup && !editedGone
      ? renderLedSetup({
          strip: editedStrip,
          name: editedEntry?.kind === "strip" ? stripName(editedEntry, t) : t("settings:nav.sections.devices"),
          primary: editedStrip === null || editedStrip === primary,
          port: editedStrip && portOf(editedStrip),
        })
      : null;

  return (
    <>
    {editor !== null ? <div className={styles.editor}>{editor}</div> : null}
    <div className={styles.page} hidden={editor !== null} ref={pageRef}>
      {entries === null || activeId === null ? (
        // The rail keeps its place empty until the lights are known.
        <nav className={styles.railPlaceholder} aria-label={t("device:page.rail.label")} />
      ) : (
        <Rail
          label={t("device:page.rail.label")}
          items={entries.map((entry) => ({ ...railItem(entry, t), mark: entry.kind !== "add" && entry.light ? <RailLook light={entry.light} /> : undefined }))}
          active={activeId}
          onSelect={selectEntry}
        />
      )}

      {/* Every page stays mounted and hides via `hidden`, so switching the
          rail never remounts a page or replays its effects. */}
      <div className={styles.main} ref={mainScrollRef}>
        {entries?.map((entry) => {
          const isActive = entry.id === activeId;
          if (entry.kind === "strip") {
            const { light } = entry;
            const port = portOf(light);
            const name = stripName(entry, t);
            // One whose controller was forgotten keeps its layout, and has nothing but one to be given.
            const changes = changing === light.id;
            if (changes || light.reason === LIGHT_REASON.NO_DEVICE) {
              return (
                <AddLight
                  key={entry.id}
                  isActive={isActive && editor === null}
                  title={name}
                  hue={hue}
                  adding={adding}
                  into={light.id}
                  onCancel={changes ? () => setChanging(null) : undefined}
                  onOpenHue={openHue}
                onDone={openHue}
                onShowPlace={onNavigateToRoomMap}
                >
                  {changes ? <RowNote tone="status">{t(isStripRow(light) ? "device:strip.add.changing" : "device:light.changing")}</RowNote> : null}
                </AddLight>
              );
            }
            if (port !== null) {
              return (
                <StripPage
                  key={entry.id}
                  isActive={isActive}
                  light={light}
                  port={port}
                  name={name}
                  serial={serial}
                  onSwitch={(on) => onSwitchLight(light, on)}
                  onNavigateToLedSetup={onNavigateToLedSetup && (() => onNavigateToLedSetup(light.id))}
                  capturedDisplay={capturedDisplay}
                  onNavigateToRoomMap={onNavigateToRoomMap}
                  onChangeDevice={() => setChanging(light.id)}
                />
              );
            }
            if (light.brand === LIGHT_BRAND.WLED && light.address !== null) {
              return (
                <WledStripPage
                  key={entry.id}
                  isActive={isActive}
                  light={light}
                  ip={light.address}
                  name={name}
                  adding={adding}
                  onSwitch={(on) => onSwitchLight(light, on)}
                  onNavigateToLedSetup={onNavigateToLedSetup && (() => onNavigateToLedSetup(light.id))}
                  capturedDisplay={capturedDisplay}
                  onNavigateToRoomMap={onNavigateToRoomMap}
                  onChangeDevice={() => setChanging(light.id)}
                />
              );
            }
            if (isBrandLight(light)) {
              return (
                <BrandLightPage
                  key={entry.id}
                  isActive={isActive}
                  light={light}
                  name={name}
                  adding={adding}
                  onSwitch={(on) => onSwitchLight(light, on)}
                  onShowPlace={onNavigateToRoomMap}
                  onChangeDevice={() => setChanging(light.id)}
                />
              );
            }
            return <UnknownStripPage key={entry.id} isActive={isActive} light={light} name={name} />;
          }
          if (entry.kind === "add") {
            return (
              <AddLight
                key={entry.id}
                // Out of sight under LED Setup, it looks for nothing.
                isActive={isActive && editor === null}
                title={t("lights:stage.addLight")}
                hue={hue}
                adding={adding}
                onOpenHue={openHue}
                onDone={openHue}
                onShowPlace={onNavigateToRoomMap}
              >
                {forgotten === null ? null : (
                  <HueNoteLine
                    note={{
                      lines: [t(forgotten.code === HUE_FORGET_STATUS.OK ? "hue:page.forgetResult.ok" : "hue:page.forgetResult.partial")],
                      code: forgotten.code === HUE_FORGET_STATUS.OK ? null : forgotten.code,
                      testId: "hue-forget-result",
                    }}
                  />
                )}
              </AddLight>
            );
          }
          return null;
        })}

        <LitHuePage
          isActive={showsHue}
          hue={hue}
          onForgotten={showForgotten}
          {...huePlacements}
          onNavigateToRoomMap={onNavigateToRoomMap}
          onSwitchLight={onSwitchLight}
          onStopHue={onStopHue}
          colorRow={<ColorCorrectionRow />}
          offBehavior={hueOffBehavior}
          onOffBehaviorChange={chooseHueOffBehavior}
        />
      </div>
    </div>
    </>
  );
}
