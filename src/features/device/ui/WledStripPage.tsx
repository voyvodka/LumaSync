import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { WLED_STATUS, type WledCommandStatus, type WledDeviceInfo } from "@/shared/contracts/device";
import { parseCommandError } from "@/shared/contracts/status";
import type { LedStrip, StripTransport } from "@/shared/contracts/strips";
import { useHeldFlag, useHeldValue } from "@/shared/lib/useHeldFlag";
import { DeviceStateRow } from "@/shared/ui/DeviceStateRow/DeviceStateRow";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowButton, RowNote, SettingRow } from "@/shared/ui/SettingRow/SettingRow";

import { STRIP_STATE_VIEW, wledStripState } from "../model/stripState";
import { FLASH_PROBLEM_KEYS, useStripUnlit, type FlashOutcome } from "../state/stripFlash";
import { useWledConnect, type WledConnectDeps } from "../state/useWledConnect";
import type { ActiveWledSink } from "../useWledSink";
import { testWledBridge } from "../wledApi";
import { WledAddressRow } from "./AddStripRows";
import { StripFlash } from "./StripFlash";
import { StripHealthRow, type HealthResult } from "./StripHealthRow";
import { ColorCorrectionRow } from "./ColorCorrectionRow";
import { StripLayoutRow } from "./StripLayoutRow";
import { StripName } from "./StripName";
import { UnlitHelp, WledCodedNote } from "./StripNotes";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";

type WledTransport = Extract<StripTransport, { kind: "wled" }>;

export interface WledStripPageProps {
  isActive: boolean;
  strip: LedStrip & { transport: WledTransport };
  name: string;
  wled: Pick<ActiveWledSink, "activeWledIp" | "activeWledReachable" | "restore" | "markConnected" | "forget">;
  onNavigateToLedSetup?: () => void;
  /** The captured display, named when there is more than one; for the Layout row. */
  capturedDisplay?: string | null;
  onNavigateToRoomMap?: () => void;
  autoFlash?: boolean;
  onAutoFlashDone?: () => void;
  connectDeps?: WledConnectDeps;
  checkBridge?: typeof testWledBridge;
}

/**
 * A WLED strip's page: its state in a word and the one thing to do about it, the LED count the
 * device reports, and its layout. WLED owns its chip and colour order, so there are no hardware rows.
 */
export function WledStripPage({
  isActive,
  strip,
  name,
  wled,
  onNavigateToLedSetup,
  capturedDisplay = null,
  onNavigateToRoomMap,
  autoFlash = false,
  onAutoFlashDone,
  connectDeps,
  checkBridge = testWledBridge,
}: WledStripPageProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const { ip, ledCount } = strip.transport.sink;
  const connector = useWledConnect(connectDeps);
  const unlit = useStripUnlit(strip.id);
  const restore = wled.restore?.ip === ip ? wled.restore : null;
  const restoring = restore !== null && restore.status === null;
  const bound = wled.activeWledIp === ip;
  const connecting = useHeldFlag(connector.connecting === ip || restoring);
  const [failure, setFailure] = useState<WledCommandStatus | null>(null);
  const [flashProblem, setFlashProblem] = useState<Exclude<FlashOutcome, "lit"> | null>(null);
  const [forgetFailed, setForgetFailed] = useState<WledCommandStatus | null>(null);
  // A failed launch reconnect is said once, until this page tries again.
  const restoreFailure = !bound && failure === null ? (restore?.status ?? null) : null;
  // Bound and not answering, or the launch could not reach it.
  const state = wledStripState({ connecting, bound, silent: bound ? !wled.activeWledReachable : restoreFailure !== null, unlit });
  const view = STRIP_STATE_VIEW[state];
  const shownFailure = useHeldValue(failure ?? restoreFailure, connecting);

  // The device may be on under another address. Recorded on the strip a write with no strip named
  // lands on, which is this one while it is enabled.
  const asksAddress = strip.enabled && (bound ? !wled.activeWledReachable : shownFailure !== null);

  const [check, setCheck] = useState<{ status: WledCommandStatus; at: number } | null>(null);
  const [checkRunning, setChecking] = useState(false);
  const checking = useHeldFlag(checkRunning);
  const runCheck = async () => {
    const device: WledDeviceInfo = { ip, ledCount };
    setChecking(true);
    try {
      setCheck({ status: (await checkBridge(device)).status, at: Date.now() });
    } catch (error) {
      console.error("[LumaSync] checking the WLED device failed:", error);
      const reason = parseCommandError(error).message;
      setCheck({ status: { code: WLED_STATUS.TEST_WORKER_FAILED, message: reason, details: reason }, at: Date.now() });
    } finally {
      setChecking(false);
    }
  };
  const healthResult: HealthResult | null =
    check === null
      ? null
      : check.status.code === WLED_STATUS.TEST_LIVE_CONFIRMED
        ? { passedAt: check.at }
        : {
            problem: t("device:strip.health.problem"),
            note: <WledCodedNote status={check.status} testId="strip-health-failed" />,
          };

  // The last failure stays up through the retry and is replaced by its answer, so the note does not blink.
  const connect = async () => {
    const status = await connector.connect(ip, wled.markConnected);
    setFailure(status.code === WLED_STATUS.CONNECT_OK ? null : status);
  };

  const forget = async () => {
    setForgetFailed(null);
    const status = await wled.forget(ip);
    if (status.code !== WLED_STATUS.FORGET_OK) setForgetFailed(status);
  };

  const action =
    view.action === "flash" || state === "unlit" ? (
      <StripFlash
        stripId={strip.id}
        layout={strip.layout}
        label={state === "unlit" ? "retry" : "flash"}
        primary={state === "unlit"}
        onProblem={setFlashProblem}
        auto={autoFlash}
        onAutoDone={onAutoFlashDone}
      />
    ) : view.action === "connect" || view.action === "retry" ? (
      <RowButton primary onClick={() => void connect()} data-testid="strip-connect">
        {t(view.action === "retry" ? "device:strip.action.retry" : "device:strip.action.connect")}
      </RowButton>
    ) : null;

  // The letting-go action last, as on the Hue page.
  const menuItems = [
    ...(onNavigateToRoomMap ? [{ id: "map", label: t("device:strip.action.openInMap"), onSelect: onNavigateToRoomMap }] : []),
    {
      id: "forget",
      label: t("device:strip.action.forget"),
      danger: true,
      onSelect: () => void forget(),
      confirm: {
        text: t("device:page.wled.forgetConfirm.body", { ip }),
        confirmLabel: t("device:page.wled.forgetConfirm.confirm"),
        cancelLabel: t("device:page.wled.forgetConfirm.cancel"),
        testId: "wled-forget-confirm",
        confirmTestId: "wled-forget-confirm-yes",
      },
    },
  ];

  return (
    <section className={pageStyles.page} hidden={!isActive} aria-labelledby={headingId} data-testid="wled-strip-page">
      <StripName stripId={strip.id} name={name} renamed={strip.name !== undefined} headingId={headingId} />
      <div className={pageStyles.rows}>
        <Reveal open>
          <DeviceStateRow
            label={t("device:strip.row.device")}
            hint={t("device:strip.wledProtocol", { protocol: strip.transport.sink.protocol.toUpperCase(), port: strip.transport.sink.port })}
            value={ip}
            testId="strip-controller"
            stateKey={state}
            word={t(view.word)}
            tone={view.tone}
            stateTestId="strip-state"
            actions={action}
            menu={{ label: t("device:strip.action.more", { name }), items: menuItems, testId: "strip-more" }}
          >
            <Reveal open={shownFailure !== null}>
              {shownFailure ? (
                <WledCodedNote
                  status={shownFailure}
                  prefix={restoreFailure ? t("device:page.wled.restore.failed", { ip }) : undefined}
                  testId="wled-connect-failed"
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
            <Reveal open={forgetFailed !== null}>
              {forgetFailed ? (
                <RowNote tone="error" testId="wled-forget-failed">
                  {t("device:page.wled.status.forgetFailed")}
                </RowNote>
              ) : null}
            </Reveal>
            <Reveal open={state === "unlit"}>
              <UnlitHelp />
            </Reveal>
          </DeviceStateRow>
        </Reveal>

        <Reveal open={asksAddress}>
          {asksAddress ? (
            <WledAddressRow
              moves
              primary={false}
              onBound={wled.markConnected}
              onAdded={() => setFailure(null)}
              blocked={connecting}
              deps={connectDeps}
            />
          ) : null}
        </Reveal>

        <Reveal open>
          <SettingRow
            label={t("device:strip.row.ledCount")}
            value={t("device:strip.ledCountValue", { count: ledCount })}
            testId="strip-led-count"
          />
        </Reveal>

        <Reveal open>
          <StripLayoutRow
            strip={strip}
            primary={view.action === "flash"}
            display={capturedDisplay}
            onOpen={onNavigateToLedSetup}
          />
        </Reveal>

        <Reveal open>
          <ColorCorrectionRow />
        </Reveal>

        <Reveal open>
          <StripHealthRow
            hint={t("device:strip.hint.wledHealth")}
            result={healthResult}
            checking={checking}
            canCheck={bound}
            onCheck={() => void runCheck()}
          />
        </Reveal>
      </div>
    </section>
  );
}
