import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  DEFAULT_LED_COLOR_ORDER,
  DEFAULT_SERIAL_BAUD,
  FIRMWARE_PROFILE,
  LED_CHIP_TYPE,
  DEVICE_ERROR_CODES,
  SERIAL_CONNECT_STATUS,
  SERIAL_DISCONNECT_STATUS,
  SERIAL_HEALTH_CODES,
  SERIAL_OUTPUT_STATUS,
  type LedColorOrder,
  type SerialBaud,
} from "@/shared/contracts/device";
import { LIGHTING_MODE_KIND, normalizeColorOrder } from "@/shared/contracts/mode";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import type { LedStrip, StripHardware } from "@/shared/contracts/strips";
import { useOptionalLightingState, type LightingControlState } from "@/features/mode/state/lightingControl";
import { shellStore } from "@/features/persistence/shellStore";
import { serialBaudOf } from "@/features/strips/model/stripSelectors";
import { withoutStrip } from "@/features/strips/model/stripWrites";
import { useHeldFlag, useHeldValue } from "@/shared/lib/useHeldFlag";
import { DeviceStateRow } from "@/shared/ui/DeviceStateRow/DeviceStateRow";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowButton, RowNote } from "@/shared/ui/SettingRow/SettingRow";

import { disconnectSerialPort } from "../deviceConnectionApi";
import { isSpeedUnconfirmed, mapHealthSteps } from "../deviceStatusCard";
import { shortPortName } from "../model/deviceRail";
import { serialEntry } from "../model/localOutputs";
import { STRIP_STATE_VIEW, serialStripState } from "../model/stripState";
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
import { CodedNote, UnlitHelp, connectFailedOn } from "./StripNotes";
import { StripSpeedRow } from "./StripSpeedRow";
import { StripWhiteRow } from "./StripWhiteRow";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";
import styles from "./StripPage.module.css";

export interface StripPageProps {
  isActive: boolean;
  /** A strip on a serial port. */
  strip: LedStrip & { transport: { kind: "serial"; portName: string } };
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
  strip,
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
  const port = strip.transport.portName;
  const firmwareRowRef = useRef<HTMLDivElement | null>(null);

  const entry = useLocalOutputs(({ snapshot }) => serialEntry(snapshot, port));
  const unlit = useStripUnlit(strip.id);
  const { profile: advertised, pixelLayout: advertisedLayout } = useAdvertisedFirmware(port);
  const profile = strip.hardware.firmwareProfile ?? FIRMWARE_PROFILE.LUMASYNC_V1;
  const assumed = useFirmwareAssumed(port) && advertised === undefined && profile === FIRMWARE_PROFILE.ADALIGHT;
  const chip = strip.hardware.chipType ?? LED_CHIP_TYPE.WS2812B_GRB;
  const order: LedColorOrder = normalizeColorOrder(strip.hardware.colorOrder) ?? DEFAULT_LED_COLOR_ORDER;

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
  const connecting = useHeldFlag(device.isConnecting && device.selectedPort === port);
  const connected = entry?.connected === true;
  const state = serialStripState({
    connecting,
    entry,
    unlit,
    firmwareMismatch: connected && advertised !== undefined && advertised !== profile,
  });
  const view = STRIP_STATE_VIEW[state];

  const [flashProblem, setFlashProblem] = useState<Exclude<FlashOutcome, "lit"> | null>(null);
  const [disconnectFailed, setDisconnectFailed] = useState(false);
  const [hardwareFailed, setHardwareFailed] = useState(false);
  const saveOrSay = (patch: Partial<StripHardware>) => {
    setHardwareFailed(false);
    saveHardware(strip.id, patch).catch(() => setHardwareFailed(true));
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

  const connect = () => {
    setDisconnectFailed(false);
    void connectAsUser(device, port);
  };
  const rosterFailed = useRosterFailed(port);
  const disconnect = async (): Promise<boolean> => {
    setDisconnectFailed(false);
    const result = await disconnectSerialPort(port);
    if (result.status.code !== SERIAL_DISCONNECT_STATUS.FAILED) return true;
    setDisconnectFailed(true);
    return false;
  };
  const [forgetFailed, setForgetFailed] = useState(false);
  // Let go of first: a strip still driving must not lose its record. A refusal forgets nothing.
  const forget = async () => {
    setForgetFailed(false);
    if (connected && !(await disconnect())) return;
    try {
      await shellStore.update((state) => withoutStrip(state, strip.id));
    } catch (error) {
      console.error("[LumaSync] forgetting the strip failed:", error);
      setForgetFailed(true);
    }
  };

  // The next thing to do is the page's one amber: connecting a strip that is not, then its layout.
  const actionPrimary = view.action === "connect" || view.action === "retry";
  const action =
    view.action === "flash" || (view.action === "retry" && state === "unlit") ? (
      <StripFlash
        stripId={strip.id}
        layout={strip.layout}
        label={state === "unlit" ? "retry" : "flash"}
        primary={state === "unlit"}
        onProblem={setFlashProblem}
        onAnswer={(lit) => lit && markFirmwareAssumed(port, false)}
        auto={autoFlash}
        onAutoDone={onAutoFlashDone}
      />
    ) : view.action === "connect" || view.action === "retry" ? (
      <RowButton primary={actionPrimary} onClick={connect} data-testid="strip-connect">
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

  // Why it is not lighting: the user's own failed connect first, else what Rust recorded for the port.
  // A port let go of (DISCONNECTED) is not a failure, nor one unplugged: the state word says that.
  const unplugged = entry?.status.code === DEVICE_ERROR_CODES.PORT_NOT_FOUND;
  const entryFailed =
    entry !== null &&
    !entry.connected &&
    entry.status.code !== SERIAL_OUTPUT_STATUS.DISCONNECTED &&
    !unplugged &&
    entry.status.code !== SERIAL_CONNECT_STATUS.OK;
  const userFailed = !connected && !unplugged && connectFailedOn(device, port);
  // Held through a retry: the note stays where it is rather than closing and reopening on the same words.
  const failure = useHeldValue(userFailed ? device.statusCard : entryFailed ? entry.status : null, connecting);

  const baud = serialBaudOf(strip.hardware);
  // A check speaks for the firmware and the speed it was made with, and for no other.
  const checkable = `${profile} ${baud}`;
  const [checkedAs, setCheckedAs] = useState<string | null>(null);
  const health = (checkedAs === null || checkedAs === checkable ? device.healthChecks[port] : null) ?? null;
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
    setCheckedAs(checkable);
    device.selectPort(port);
    void device.runHealthCheck(baudRate);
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
    {
      id: "forget",
      label: t("device:strip.action.forget"),
      danger: true,
      onSelect: () => void forget(),
      confirm: {
        text: t("device:strip.forgetConfirm", { name }),
        confirmLabel: t("device:strip.action.forget"),
        cancelLabel: t("device:strip.firmware.cancel"),
        testId: "strip-forget-confirm",
        confirmTestId: "strip-forget-confirm-yes",
      },
    },
  ];

  return (
    <section className={pageStyles.page} hidden={!isActive} aria-labelledby={headingId} data-testid="strip-page">
      <StripName stripId={strip.id} name={name} renamed={strip.name !== undefined} headingId={headingId} />
      <div className={pageStyles.rows}>
        <Reveal open>
          <DeviceStateRow
            label={t("device:strip.row.controller")}
            value={product ? `${product} · ${shortPortName(port)}` : shortPortName(port)}
            hint={controllerHint}
            testId="strip-controller"
            stateKey={state}
            word={t(view.word)}
            tone={view.tone}
            stateTestId="strip-state"
            actions={action}
            menu={{ label: t("device:strip.action.more", { name }), items: menuItems, testId: "strip-more" }}
          >
            <Reveal open={failure !== null}>
              {failure ? (
                <CodedNote
                  failure={{ code: failure.code, message: failure.message, details: failure.details }}
                  testId="strip-connect-error"
                />
              ) : null}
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
            <Reveal open={forgetFailed}>
              {forgetFailed ? (
                <RowNote tone="error" testId="strip-forget-failed">
                  {t("device:strip.forgetFailed")}
                </RowNote>
              ) : null}
            </Reveal>
            <Reveal open={disconnectFailed}>
              {disconnectFailed ? <RowNote tone="error">{t("device:strip.disconnectFailed")}</RowNote> : null}
            </Reveal>
            <Reveal open={state === "unlit"}>
              <UnlitHelp />
            </Reveal>
          </DeviceStateRow>
        </Reveal>

        <Reveal open>
          <StripLayoutRow strip={strip} primary={!actionPrimary} display={capturedDisplay} onOpen={onNavigateToLedSetup} />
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
          hardware={strip.hardware}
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
        <StripWhiteRow hardware={strip.hardware} onChange={saveOrSay} />
        <Reveal open={hardwareFailed}>
          {hardwareFailed ? (
            <RowNote tone="error" testId="strip-hardware-failed">
              {t("device:strip.hardwareFailed")}
            </RowNote>
          ) : null}
        </Reveal>
        <Reveal open>
          <ColorOrderRow stripId={strip.id} order={order} canIdentify={connected} />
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
