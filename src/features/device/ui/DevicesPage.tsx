import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { HueRuntimeTriggerSource } from "@/shared/contracts/hue";
import { shellStore } from "@/features/persistence/shellStore";
import { useHueOffBehavior } from "@/features/hue/state/useHueOffBehavior";
import { useHuePlacements } from "@/features/hue/state/useHuePlacements";
import { useHueOnboarding } from "@/features/hue/useHueOnboarding";
import { HuePage, type HuePageProps } from "@/features/hue/ui/HuePage";
import { useOptionalLightingState, type LightingControlState } from "@/features/mode/state/lightingControl";
import { useSessionState } from "@/shared/lib/useSessionState";
import { Rail } from "@/shared/ui/Rail/Rail";
import { primaryStrip, stripsOf } from "@/features/strips/model/stripSelectors";
import type { LightingOutputsStatusCode } from "@/shared/contracts/lightingRuntime";
import { LIGHTING_MODE_KIND } from "@/shared/contracts/mode";
import type { LedStrip } from "@/shared/contracts/strips";
import type { DeviceCategory, DeviceCategoryRequest } from "../model/deviceCategories";
import {
  categoryOfEntry,
  deviceRailEntries,
  entryForCategory,
  type DeviceRailEntry,
} from "../model/deviceRail";
import { railItem, stripName } from "./deviceRailRows";
import { AddStripPage, FoundPortPage } from "./AddStripPage";
import type { AddedOutput } from "./AddStripRows";
import { ColorCorrectionRow } from "./ColorCorrectionRow";
import { StripPage } from "./StripPage";
import { WledStripPage } from "./WledStripPage";
import { useDeviceConnection } from "../useDeviceConnection";
import { useActiveWledSink } from "../useWledSink";
import styles from "./DevicesPage.module.css";

/** How long an added strip is waited for before the page stops expecting it. */
const ARRIVAL_WAIT_MS = 5000;

/** The strip LED Setup lays out, as Devices knows it. */
export interface LedSetupTarget {
  /** `null` with no strip saved yet: the first layout makes one. */
  strip: LedStrip | null;
  /** Its name on the rail, for the way back. */
  name: string;
  /** The strip a layout with no strip named applies to — the one the lighting reads. */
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
  /** Forwarded to the Hue page; see `HuePageProps.onStopHue`. */
  onStopHueOutput: (triggerSource: HueRuntimeTriggerSource) => Promise<void>;
  /** Forwarded to the Hue page; see `HuePageProps.onRestartHue`. */
  onRestartHueOutput: () => Promise<LightingOutputsStatusCode | null>;
  /** Opens a category from outside, e.g. a notice's "Devices" action for Hue. */
  categoryRequest?: DeviceCategoryRequest | null;
  /** The category on view and the strip whose page it is, and `null` on unmount; the shell's notices defer to it. */
  onVisibleCategoryChange?: (category: DeviceCategory | null, stripId?: string) => void;
  /** A bridge is paired and Hue is streaming: the bridge row's dot. */
  hueActive?: boolean;
}

const selectLightingOff = (state: LightingControlState | null) => state?.lightingMode.kind === LIGHTING_MODE_KIND.OFF;
const selectHueLeftOut = (state: LightingControlState | null) => state?.hueHeldOutReason ?? null;

/** The Hue page beside the running mode, read here so a mode change re-renders this page and not the rail
 *  or an open LED Setup. */
function LitHuePage(props: Omit<HuePageProps, "lightingOff" | "leftOutReason">) {
  const lightingOff = useOptionalLightingState(selectLightingOff);
  const leftOutReason = useOptionalLightingState(selectHueLeftOut);
  return <HuePage {...props} lightingOff={lightingOff} leftOutReason={leftOutReason} />;
}

export function DevicesPage({
  onNavigateToRoomMap,
  onNavigateToLedSetup,
  ledSetup = null,
  renderLedSetup,
  onLedSetupStripGone,
  capturedDisplay = null,
  onStopHueOutput,
  onRestartHueOutput,
  categoryRequest = null,
  onVisibleCategoryChange,
  hueActive = false,
}: DevicesPageProps) {
  const { t } = useTranslation();

  // Mounted once and handed to the children whole: `useHueOnboarding` composes
  // the polling loops, so a second mount doubles the traffic to the bridge.
  const hue = useHueOnboarding();
  const device = useDeviceConnection();

  const { selectedAreaId } = hue;
  // The controller scans what is plugged in as it starts, and the port watcher keeps the list in step.
  const { connectedPort } = device;
  const wled = useActiveWledSink();
  const { activeWledIp } = wled;

  const huePlacements = useHuePlacements(selectedAreaId);
  const [hueOffBehavior, chooseHueOffBehavior] = useHueOffBehavior();

  // -------------------------------------------------------------------------
  // The rail: one row per device
  // -------------------------------------------------------------------------
  // Remembered for the session, so a return opens on the rows it left instead of filling them in.
  const [strips, setStrips] = useSessionState<LedStrip[] | null>("devices.strips", null);
  // Until this visit has read them they are the last visit's, and may miss a strip saved since.
  const [stripsRead, setStripsRead] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const read = () => {
      shellStore
        .load()
        .then((state) => {
          if (cancelled) return;
          setStrips(stripsOf(state));
          setStripsRead(true);
        })
        .catch((error: unknown) => {
          console.error("[LumaSync] Devices: reading the strips failed:", error);
        });
    };
    read();
    // A connect, a WLED bind or a forget rewrites the strips from elsewhere.
    const stop = shellStore.onSaved((saved) => {
      if ("ledStrips" in saved) read();
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [setStrips]);

  // A bridge is the Hue row once it is paired; before that it is something found.
  const pairedBridgeId = hue.credentials !== null ? hue.selectedBridgeId : null;
  const entries: DeviceRailEntry[] | null =
    strips === null
      ? null
      : deviceRailEntries({
          strips,
          ports: device.ports,
          connectedPort,
          activeWledIp,
          hue: {
            bridgeName: pairedBridgeId !== null ? (hue.selectedBridge?.name ?? null) : null,
            pairedBridgeId,
            streaming: hueActive,
            found: hue.bridges,
          },
        });

  // A deep link wins once; after that the row the user last chose stays, until a restart.
  const [storedEntry, setStoredEntry] = useSessionState<string | null>("devices.entry", null);
  const [handledRequest, setHandledRequest] = useSessionState<number | null>("devices.handledRequest", null);
  const named = categoryRequest?.stripId;
  const namedKnown = stripsRead || named === undefined || strips?.some((strip) => strip.id === named);
  if (entries !== null && categoryRequest !== null && categoryRequest.nonce !== handledRequest && namedKnown) {
    setHandledRequest(categoryRequest.nonce);
    setStoredEntry(entryForCategory(entries, categoryRequest.category, named));
  }
  // A row that went away (a port unplugged, a strip forgotten) falls back to the first strip; a
  // found bridge that was just paired is the Hue row now.
  const activeEntry: DeviceRailEntry | null =
    entries === null
      ? null
      : (entries.find((entry) => entry.id === storedEntry) ??
        (pairedBridgeId !== null && storedEntry === `bridge:${pairedBridgeId}`
          ? entries.find((entry) => entry.kind === "hue")
          : undefined) ??
        entries.find((entry) => entry.id === entryForCategory(entries, "strips")) ??
        null);
  const activeCategory: DeviceCategory = activeEntry ? categoryOfEntry(activeEntry) : "strips";
  const activeId = activeEntry?.id ?? null;
  // What was just added opens as the strip it became, and asks whether it lit. The strip appears
  // once the save lands, a render or two after the connect answers. A save that never lands must not
  // leave it waiting: a later connect of the same port would jump the page and flash unasked.
  const [arriving, setArriving] = useState<AddedOutput | null>(null);
  const [flashFor, setFlashFor] = useState<string | null>(null);
  const clearFlash = useCallback(() => setFlashFor(null), []);
  useEffect(() => {
    if (arriving === null) return;
    const timer = setTimeout(() => setArriving(null), ARRIVAL_WAIT_MS);
    return () => clearTimeout(timer);
  }, [arriving]);
  const selectEntry = (id: string) => {
    setArriving(null);
    setStoredEntry(id);
    const entry = entries?.find((candidate) => candidate.id === id);
    if (entry?.kind === "port") device.selectPort(entry.port.portName);
  };

  // Layout effects, so a notice this page already shows is gone before paint.
  const activeStripId = activeEntry?.kind === "strip" ? activeEntry.strip.id : null;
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
  if (arriving !== null && entries !== null) {
    const landed = entries.find(
      (entry) =>
        entry.kind === "strip" &&
        (arriving.kind === "serial"
          ? entry.strip.transport?.kind === "serial" && entry.strip.transport.portName === arriving.portName
          : entry.strip.transport?.kind === "wled" && entry.strip.transport.sink.ip === arriving.ip),
    );
    if (landed?.kind === "strip") {
      setArriving(null);
      setStoredEntry(landed.id);
      setFlashFor(landed.strip.id);
    }
  }

  // Adding moves the strip that is driven now: one strip at a time until several can run.
  const driven = strips?.find((strip) => strip.enabled && strip.transport !== null) ?? null;
  const drivenEntry = entries?.find((entry) => entry.kind === "strip" && entry.strip === driven);
  const replaces = drivenEntry?.kind === "strip" ? stripName(drivenEntry, t) : null;
  const foundPorts = entries?.flatMap((entry) => (entry.kind === "port" ? [entry.port] : [])) ?? [];
  const otherPorts = device.ports.filter((port) => !port.isSupported);
  const showsHue = activeEntry?.kind === "hue" || activeEntry?.kind === "bridge";

  // With no strip named, the strip a layout with no strip named applies to; none before the first.
  const editedStrip =
    ledSetup === null || strips === null
      ? null
      : ledSetup.stripId === null
        ? (primaryStrip(strips) ?? null)
        : (strips.find((strip) => strip.id === ledSetup.stripId) ?? null);
  // Not the "no strip yet" of a first layout, which would lay out another one: forgotten while open, or
  // saved since the last visit and not read yet.
  const editedMissing = ledSetup !== null && ledSetup.stripId !== null && strips !== null && editedStrip === null;
  const editedGone = editedMissing && stripsRead;
  useEffect(() => {
    if (editedGone) onLedSetupStripGone?.();
  }, [editedGone, onLedSetupStripGone]);
  const editedEntry = entries?.find((entry) => entry.kind === "strip" && entry.strip.id === editedStrip?.id);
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
    ledSetup !== null && strips !== null && renderLedSetup && !editedMissing
      ? renderLedSetup({
          strip: editedStrip,
          name: editedEntry?.kind === "strip" ? stripName(editedEntry, t) : t("settings:nav.sections.devices"),
          primary: editedStrip === null || editedStrip.id === primaryStrip(strips)?.id,
          port: editedStrip?.transport?.kind === "serial" ? editedStrip.transport.portName : null,
        })
      : null;

  return (
    <>
    {editor !== null ? <div className={styles.editor}>{editor}</div> : null}
    <div className={styles.page} hidden={editor !== null}>
      {entries === null || activeId === null ? (
        // The strips are read from the saved state; the rail keeps its place empty until they are known.
        <nav className={styles.railPlaceholder} aria-label={t("device:page.rail.label")} />
      ) : (
        <Rail
          label={t("device:page.rail.label")}
          items={entries.map((entry) => railItem(entry, t))}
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
            const transport = entry.strip.transport;
            const name = stripName(entry, t);
            if (transport?.kind === "serial") {
              return (
                <StripPage
                  key={entry.id}
                  isActive={isActive}
                  strip={{ ...entry.strip, transport }}
                  name={name}
                  device={device}
                  onNavigateToLedSetup={onNavigateToLedSetup && (() => onNavigateToLedSetup(entry.strip.id))}
                  capturedDisplay={capturedDisplay}
                  onNavigateToRoomMap={onNavigateToRoomMap}
                  autoFlash={flashFor === entry.strip.id}
                  onAutoFlashDone={clearFlash}
                />
              );
            }
            if (transport?.kind === "wled") {
              return (
                <WledStripPage
                  key={entry.id}
                  isActive={isActive}
                  strip={{ ...entry.strip, transport }}
                  name={name}
                  wled={wled}
                  onNavigateToLedSetup={onNavigateToLedSetup && (() => onNavigateToLedSetup(entry.strip.id))}
                  capturedDisplay={capturedDisplay}
                  onNavigateToRoomMap={onNavigateToRoomMap}
                  autoFlash={flashFor === entry.strip.id}
                  onAutoFlashDone={clearFlash}
                />
              );
            }
            // A strip whose controller was forgotten keeps its layout; giving it one is adding.
            return (
              <AddStripPage
                key={entry.id}
                isActive={isActive}
                title={name}
                ports={foundPorts}
                otherPorts={otherPorts}
                device={device}
                onWledBound={wled.markConnected}
                boundWledIp={activeWledIp}
                replaces={null}
                onAdded={setArriving}
              />
            );
          }
          if (entry.kind === "port") {
            return (
              <FoundPortPage
                key={entry.id}
                isActive={isActive}
                port={entry.port}
                device={device}
                replaces={replaces}
                onAdded={setArriving}
              />
            );
          }
          if (entry.kind === "add") {
            return (
              <AddStripPage
                key={entry.id}
                isActive={isActive}
                title={t("device:strip.add.title")}
                ports={foundPorts}
                otherPorts={otherPorts}
                device={device}
                onWledBound={wled.markConnected}
                boundWledIp={activeWledIp}
                replaces={replaces}
                onAdded={setArriving}
              />
            );
          }
          return null;
        })}

        <LitHuePage
          isActive={showsHue}
          hue={hue}
          foundBridge={activeEntry?.kind === "bridge" ? activeEntry.bridge : null}
          {...huePlacements}
          onNavigateToRoomMap={onNavigateToRoomMap}
          onStopHue={onStopHueOutput}
          onRestartHue={onRestartHueOutput}
          colorRow={<ColorCorrectionRow />}
          offBehavior={hueOffBehavior}
          onOffBehaviorChange={chooseHueOffBehavior}
        />
      </div>
    </div>
    </>
  );
}
