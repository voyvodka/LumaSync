import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  DEFAULT_LED_COLOR_ORDER,
  DEFAULT_SERIAL_BAUD,
  DEVICE_ERROR_CODES,
  FIRMWARE_PROFILE,
  LED_CHIP_TYPE,
  SERIAL_CONNECT_STATUS,
  SERIAL_DISCONNECT_STATUS,
  SERIAL_HEALTH_CODES,
  SERIAL_OUTPUT_STATUS,
  type LedColorOrder,
  type SerialBaud,
} from "@/shared/contracts/device";
import { LIGHT_STATE, type LightRow } from "@/shared/contracts/lights";
import { LIGHTING_MODE_KIND, normalizeColorOrder } from "@/shared/contracts/mode";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import type { StripHardware } from "@/shared/contracts/strips";
import { isSwitchedOff, lightWhyOf } from "@/features/lights/model/lightState";
import { retryOneLight } from "@/features/lights/state/lightCommands";
import { useOptionalLightingState, type LightingControlState } from "@/features/mode/state/lightingControl";
import { shellStore } from "@/features/persistence/shellStore";
import { checkSetupOf, serialBaudOf } from "@/features/strips/model/stripSelectors";
import { useHeldFlag, useHeldValue } from "@/shared/lib/useHeldFlag";
import { DeviceStateRow } from "@/shared/ui/DeviceStateRow/DeviceStateRow";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowButton, RowNote } from "@/shared/ui/SettingRow/SettingRow";

import { disconnectSerialPort } from "../deviceConnectionApi";
import { isSpeedUnconfirmed, mapHealthSteps } from "../deviceStatusCard";
import { shortPortName } from "../model/deviceRail";
import { hardwareOf } from "../model/lightHardware";
import { serialEntry } from "../model/localOutputs";
import { STRIP_PAGE_VIEW, stripViewOf } from "../model/stripState";
import { addToRoomMap, connectAsUser, useRosterFailed } from "../state/connectAsUser";
import { markFirmwareAssumed, useFirmwareAssumed } from "../state/assumedFirmware";
import { useLocalOutputs } from "../state/localOutputsStore";
import { FLASH_PROBLEM_KEYS, useStripUnlit, type FlashOutcome } from "../state/stripFlash";
import { useAdvertisedFirmware } from "../useAdvertisedFirmware";
import type { UseDeviceConnectionResult } from "../useDeviceConnection";
import { ChipRow, ColorOrderRow, FirmwareRow, saveHardware } from "./StripHardwareRows";
import { ColorCorrectionRow } from "./ColorCorrectionRow";
import { StripFlash } from "./StripFlash";
import { StripHealthRow, type HealthResult } from "./StripHealthRow";
import { StripLayoutRow } from "./StripLayoutRow";
import { StripName } from "./StripName";
import { useStripForget } from "./useStripForget";
import { CodedNote, LightWhyNote, UnlitHelp, connectFailedOn } from "./StripNotes";
import { StripSpeedRow } from "./StripSpeedRow";
import { StripWhiteRow } from "./StripWhiteRow";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";
import styles from "./StripPage.module.css";

export interface StripPageProps {
  isActive: boolean;
  /** The row of a strip on a USB cable. */
  light: LightRow;
  /** Its port. */
  port: string;
  /** The name as shown: the user's, or the device's. */
  name: string;
  device: UseDeviceConnectionResult;
  onNavigateToLedSetup?: () => void;
  /** The captured display, named when there is more than one; for the Layout row. */
  capturedDisplay?: string | null;
  onNavigateToRoomMap?: () => void;
  /** The strip was just added: flash it and ask as soon as it is connected. */
  autoFlash?: boolean;
  onAutoFlashDone?: () => void;
}

/** What an entry says of a port that is closed and did not fail: it was let go of. */
const NO_FAILURE: ReadonlySet<string> = new Set([SERIAL_CONNECT_STATUS.OK, SERIAL_OUTPUT_STATUS.DISCONNECTED]);

/** A mode writes to the local output, and holds the strip's port open to do it. */
const selectLocalOutputLit = (state: LightingControlState | null) =>
  state !== null && state.lightingMode.kind !== LIGHTING_MODE_KIND.OFF && state.outputTargets.includes("usb");

/**
 * A USB strip's page: its state in a word and the one thing to do about it, its layout, the
 * hardware it is built from, and a health check. Daily controls — on, off, brightness — are on
 * Lights; this page sets the strip up.
 */
export function StripPage({
  isActive,
  light,
  port,
  name,
  device,
  onNavigateToLedSetup,
  capturedDisplay = null,
  onNavigateToRoomMap,
  autoFlash = false,
  onAutoFlashDone,
}: StripPageProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const hardware = hardwareOf(light);
  const firmwareRowRef = useRef<HTMLDivElement | null>(null);

  // How it is comes from its row; the registry says whether its port is open now, which a check, a
  // disconnect and Find order need, and the OS error behind a port that would not open.
  const entry = useLocalOutputs(({ snapshot }) => serialEntry(snapshot, port));
  const unlit = useStripUnlit(light.id);
  const { profile: advertised, pixelLayout: advertisedLayout } = useAdvertisedFirmware(port, {
    firmware: light.firmware,
    at: entry?.updatedAtUnixMs ?? null,
  });
  const profile = hardware.firmwareProfile ?? FIRMWARE_PROFILE.LUMASYNC_V1;
  const assumed = useFirmwareAssumed(port) && advertised === undefined && profile === FIRMWARE_PROFILE.ADALIGHT;
  const chip = hardware.chipType ?? LED_CHIP_TYPE.WS2812B_GRB;
  const order: LedColorOrder = normalizeColorOrder(hardware.colorOrder) ?? DEFAULT_LED_COLOR_ORDER;

  const plugged = device.ports.find((candidate) => candidate.portName === port);
  const product = plugged?.product ?? null;
  const usbId =
    plugged?.vid !== undefined && plugged.pid !== undefined
      ? `${plugged.vid.toString(16).padStart(4, "0")}:${plugged.pid.toString(16).padStart(4, "0")}`.toUpperCase()
      : null;
  // Only what the row does not show already: with nothing enumerated there is nothing to add.
  const controllerHint =
    plugged?.manufacturer || usbId
      ? [plugged?.manufacturer, usbId && `USB ${usbId}`, port].filter(Boolean).join(" · ")
      : undefined;
  const [retrying, setRetrying] = useState(false);
  const trying = useHeldFlag(retrying || light.state === LIGHT_STATE.OPENING);
  const connected = entry?.connected === true;
  // Of a strip that is switched off the row says no more than that: its port, and the user's own connect,
  // say why it is out. One that is off by itself is turned on by that connect alone, its port open or not.
  const out = isSwitchedOff(light) && !(light.enabled && connected);
  const refused = entry !== null && !NO_FAILURE.has(entry.status.code) ? entry.status : null;
  const failure = useHeldValue(out ? (connectFailedOn(device, port) ? device.statusCard : refused) : null, trying);
  const view = stripViewOf(light, {
    trying,
    unlit,
    firmwareMismatch: connected && advertised !== undefined && advertised !== profile,
    out: !out ? null : entry?.status.code === DEVICE_ERROR_CODES.PORT_NOT_FOUND ? "unplugged" : failure === null ? "away" : "refused",
  });

  const [flashProblem, setFlashProblem] = useState<Exclude<FlashOutcome, "lit"> | null>(null);
  const [disconnectFailed, setDisconnectFailed] = useState(false);
  const [hardwareFailed, setHardwareFailed] = useState(false);
  const saveOrSay = (patch: Partial<StripHardware>) => {
    setHardwareFailed(false);
    saveHardware(light.id, patch).catch(() => setHardwareFailed(true));
  };
  const [dontAsk, setDontAsk] = useState(false);
  // Whether the room map has a placement on this port; `null` until the store answers.
  const [placed, setPlaced] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    const placedOn = (roomMap: RoomMapConfig | null | undefined) =>
      roomMap?.usbStrips.some((placement) => placement.portName === port) ?? false;
    shellStore
      .load()
      .then((stored) => {
        if (cancelled) return;
        setDontAsk(stored.dontWarnFirmwareProfileMismatch === true);
        setPlaced(placedOn(stored.roomMap));
      })
      .catch((error: unknown) => {
        console.error("[LumaSync] reading the strip's settings failed:", error);
      });
    const stop = shellStore.onSaved((saved) => {
      if ("roomMap" in saved) setPlaced(placedOn(saved.roomMap));
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [port]);

  // `retry_light` refuses a strip that is switched off: the user's own connect opens its port and turns it
  // on, in the place of the one that was. For the others the row says what comes of the try.
  const retry = () => {
    setDisconnectFailed(false);
    setRetrying(true);
    (out ? connectAsUser(device, port) : retryOneLight(light.id))
      .catch((error: unknown) => console.error("[LumaSync] trying the strip again failed:", error))
      .finally(() => setRetrying(false));
  };
  const rosterFailed = useRosterFailed(port);
  const disconnect = async () => {
    setDisconnectFailed(false);
    const result = await disconnectSerialPort(port);
    setDisconnectFailed(result.status.code === SERIAL_DISCONNECT_STATUS.FAILED);
  };
  const forget = useStripForget(light.id, name);

  const isUnlit = view === STRIP_PAGE_VIEW.unlit;
  // The next thing to do is the page's one amber: connecting a strip that is not, then its layout.
  const actionPrimary = isUnlit || view.action === "connect" || view.action === "retry";
  const action =
    view.action === "flash" ? (
      <StripFlash
        stripId={light.id}
        label={isUnlit ? "retry" : "flash"}
        primary={isUnlit}
        onProblem={setFlashProblem}
        onAnswer={(lit) => lit && markFirmwareAssumed(port, false)}
        auto={autoFlash}
        onAutoDone={onAutoFlashDone}
      />
    ) : view.action === "connect" || view.action === "retry" ? (
      <RowButton primary={actionPrimary} onClick={retry} data-testid="strip-connect">
        {t(view.action === "retry" ? "device:strip.action.retry" : "device:strip.action.connect")}
      </RowButton>
    ) : view.action === "settings" ? (
      <RowButton
        onClick={() => firmwareRowRef.current?.querySelector<HTMLElement>("[aria-checked='true']")?.focus()}
        data-testid="strip-settings"
      >
        {t("device:strip.action.settings")}
      </RowButton>
    ) : null;

  // Held through a retry: the note stays where it is rather than closing and reopening on the same words.
  const why = useHeldValue(lightWhyOf(light), trying);
  const whyCode = useHeldValue(light.detail, trying);
  const osError = entry !== null && !entry.connected && entry.status.code === whyCode ? entry.status.details : null;

  const baud = serialBaudOf(hardware);
  // A check speaks for the firmware and the speed it was made with, and for no other.
  const setup = checkSetupOf(hardware);
  const lastCheck = device.healthChecks[port] ?? null;
  const health = lastCheck?.madeWith === setup ? lastCheck : null;
  const checking = useHeldFlag(device.healthCheckingPort === port);
  // The check has to open the port itself, so on a strip the lights are using it could only fail.
  const inUse = useOptionalLightingState(selectLocalOutputLit) && connected;
  const [askedInUse, setAskedInUse] = useState(false);
  if (askedInUse && !inUse) setAskedInUse(false);
  /** With a speed it listens for the board there; without one it asks for a handshake. */
  const check = (baudRate?: SerialBaud) => {
    if (inUse) {
      setAskedInUse(true);
      return;
    }
    device.selectPort(port);
    void device.runHealthCheck(setup, baudRate);
  };
  const failedStep = health ? mapHealthSteps(health).find((step) => !step.pass) : undefined;
  // Adalight has no answer to give: its silence, or the greeting some sketches repeat, is no fault.
  const portOnly =
    profile === FIRMWARE_PROFILE.ADALIGHT &&
    failedStep !== undefined &&
    (failedStep.code === SERIAL_HEALTH_CODES.HANDSHAKE_TIMEOUT || failedStep.code === SERIAL_HEALTH_CODES.PROTOCOL_ERROR);
  const healthResult: HealthResult | null =
    health === null
      ? null
      : isSpeedUnconfirmed(health)
        ? {
            unconfirmed: t("device:healthCheck.serialHealthCodes.SERIAL_SPEED_UNCONFIRMED.label"),
            note: (
              <RowNote tone="status" testId="strip-health-unconfirmed">
                {t("device:healthCheck.serialHealthCodes.SERIAL_SPEED_UNCONFIRMED.hint")}
              </RowNote>
            ),
          }
        : health.pass || portOnly
          ? { passedAt: health.checkedAtUnixMs, portOnly }
          : {
              problem: failedStep?.text ? t(failedStep.text.labelKey) : t("device:healthCheck.failTitle"),
              note: (
                <RowNote tone="error" testId="strip-health-failed">
                  {failedStep?.text ? t(failedStep.text.hintKey) : (failedStep?.message ?? t("device:healthCheck.failBody"))}
                  {failedStep?.text?.details ? <span className={styles.detail}> {failedStep.text.details}</span> : null}
                </RowNote>
              ),
            };

  const menuItems = [
    ...(connected
      ? [{ id: "disconnect", label: t("device:strip.action.disconnect"), onSelect: () => void disconnect() }]
      : []),
    // A launch reconnect writes no placement; this is the way to one without reconnecting.
    ...(connected && placed === false
      ? [{ id: "place", label: t("device:strip.action.addToMap"), onSelect: () => void addToRoomMap(port) }]
      : []),
    ...(onNavigateToRoomMap ? [{ id: "map", label: t("device:strip.action.openInMap"), onSelect: onNavigateToRoomMap }] : []),
    forget.item,
  ];

  return (
    <section className={pageStyles.page} hidden={!isActive} aria-labelledby={headingId} data-testid="strip-page">
      <StripName stripId={light.id} name={name} renamed={light.name !== null} headingId={headingId} />
      <div className={pageStyles.rows}>
        <Reveal open>
          <DeviceStateRow
            label={t("device:strip.row.controller")}
            value={product ? `${product} · ${shortPortName(port)}` : shortPortName(port)}
            hint={controllerHint}
            testId="strip-controller"
            stateKey={view.word}
            word={t(view.word)}
            tone={view.tone}
            stateTestId="strip-state"
            actions={action}
            menu={{ label: t("device:strip.action.more", { name }), items: menuItems, testId: "strip-more" }}
          >
            <Reveal open={why !== null}>{why ? <LightWhyNote why={why} code={whyCode} details={osError} /> : null}</Reveal>
            <Reveal open={failure !== null}>
              {failure ? <CodedNote failure={failure} testId="strip-connect-error" /> : null}
            </Reveal>
            <Reveal open={flashProblem !== null}>
              {flashProblem ? (
                <RowNote tone="error" testId="strip-flash-problem">
                  {t(FLASH_PROBLEM_KEYS[flashProblem])}
                </RowNote>
              ) : null}
            </Reveal>
            <Reveal open={rosterFailed}>
              {rosterFailed ? (
                <RowNote tone="error" testId="strip-roster-failed">
                  {t("device:strip.roomMapFailed")}
                </RowNote>
              ) : null}
            </Reveal>
            {forget.note}
            <Reveal open={disconnectFailed}>
              {disconnectFailed ? <RowNote tone="error">{t("device:strip.disconnectFailed")}</RowNote> : null}
            </Reveal>
            <Reveal open={isUnlit}>
              <UnlitHelp />
            </Reveal>
          </DeviceStateRow>
        </Reveal>

        <Reveal open>
          <StripLayoutRow layout={light.layout} primary={!actionPrimary} display={capturedDisplay} onOpen={onNavigateToLedSetup} />
        </Reveal>

        <Reveal open>
          <div ref={firmwareRowRef}>
            <FirmwareRow
              profile={profile}
              advertised={advertised}
              assumed={assumed}
              dontAsk={dontAsk}
              onChange={(next) => {
                markFirmwareAssumed(port, false);
                saveOrSay({ firmwareProfile: next });
              }}
            />
          </div>
        </Reveal>
        <StripSpeedRow
          hardware={hardware}
          connected={connected}
          inUse={inUse}
          checking={checking}
          onChange={saveOrSay}
          onCheck={check}
        />
        <Reveal open>
          <ChipRow
            chip={chip}
            profile={profile}
            advertisedLayout={advertisedLayout}
            onChange={(next) => saveOrSay({ chipType: next })}
          />
        </Reveal>
        <StripWhiteRow hardware={hardware} onChange={saveOrSay} />
        <Reveal open={hardwareFailed}>
          {hardwareFailed ? (
            <RowNote tone="error" testId="strip-hardware-failed">
              {t("device:strip.hardwareFailed")}
            </RowNote>
          ) : null}
        </Reveal>
        <Reveal open>
          <ColorOrderRow stripId={light.id} order={order} canIdentify={connected} />
        </Reveal>
        <Reveal open>
          <ColorCorrectionRow />
        </Reveal>

        <Reveal open>
          <StripHealthRow
            hint={t("device:strip.hint.health")}
            result={healthResult}
            checking={checking}
            canCheck={connected}
            blocked={device.isHealthChecking}
            notRun={
              askedInUse ? (
                <RowNote tone="status" testId="strip-health-in-use">
                  {t("device:strip.health.inUse")}
                </RowNote>
              ) : null
            }
            onCheck={() => check(baud === DEFAULT_SERIAL_BAUD ? undefined : baud)}
          />
        </Reveal>
      </div>
    </section>
  );
}
