import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { WLED_STATUS, type WledCommandStatus, type WledDeviceInfo } from "@/shared/contracts/device";
import { LIGHT_REASON, LIGHT_STATE, RETRY_LIGHT_STATUS, type LightRow } from "@/shared/contracts/lights";
import { parseCommandError } from "@/shared/contracts/status";
import { isLetGo, isSwitchedOff, lightWhyOf } from "@/features/lights/model/lightState";
import { retryOneLight } from "@/features/lights/state/lightCommands";
import { useHeldFlag, useHeldValue } from "@/shared/lib/useHeldFlag";
import { DeviceStateRow } from "@/shared/ui/DeviceStateRow/DeviceStateRow";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowButton, RowNote, SettingRow } from "@/shared/ui/SettingRow/SettingRow";

import { STRIP_PAGE_VIEW, stripViewOf } from "../model/stripState";
import { FLASH_PROBLEM_KEYS, useStripUnlit, type FlashOutcome } from "../state/stripFlash";
import { wledOutput } from "../model/localOutputs";
import { useLocalOutputs } from "../state/localOutputsStore";
import { useWledConnect, type WledConnectDeps } from "../state/useWledConnect";
import type { ActiveWledSink } from "../useWledSink";
import { testWledBridge } from "../wledApi";
import { WledAddressRow } from "./AddStripRows";
import { StripFlash } from "./StripFlash";
import { StripHealthRow, type HealthResult } from "./StripHealthRow";
import { ColorCorrectionRow } from "./ColorCorrectionRow";
import { StripLayoutRow } from "./StripLayoutRow";
import { StripName } from "./StripName";
import { useStripForget } from "./useStripForget";
import { LightWhyNote, UnlitHelp, WledCodedNote } from "./StripNotes";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";

export interface WledStripPageProps {
  isActive: boolean;
  /** The row of a WLED device. */
  light: LightRow;
  /** Its address. */
  ip: string;
  /** A write with no strip named, as a new address is, lands on this one. */
  primary: boolean;
  name: string;
  wled: Pick<ActiveWledSink, "activeWledIp" | "savedSink" | "markConnected">;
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
  light,
  ip,
  primary,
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
  const ledCount = light.deviceZones;
  const sink = wled.savedSink?.ip === ip ? wled.savedSink : null;
  const unlit = useStripUnlit(light.id);
  const bound = wled.activeWledIp === ip;
  // Of a device that is switched off the row says no more than that: the registry, and the user's own
  // connect, say why it is out.
  const answers = useLocalOutputs(({ snapshot }) => wledOutput(snapshot)?.reachable !== false);
  const restore = useLocalOutputs(({ snapshot }) => (snapshot?.wledRestore?.ip === ip ? snapshot.wledRestore : null));
  const out = isSwitchedOff(light) && !(bound && answers);
  const connector = useWledConnect(connectDeps);
  const [connectFailure, setConnectFailure] = useState<WledCommandStatus | null>(null);
  const restoring = out && restore !== null && restore.status === null;
  const [retrying, setRetrying] = useState(false);
  const trying = useHeldFlag(retrying || restoring || connector.connecting === ip || light.state === LIGHT_STATE.OPENING);
  const failure = useHeldValue(out ? (connectFailure ?? restore?.status ?? null) : null, trying);
  const [flashProblem, setFlashProblem] = useState<Exclude<FlashOutcome, "lit"> | null>(null);
  const view = stripViewOf(light, { trying, unlit, firmwareMismatch: false, out: !out ? null : failure === null ? "away" : "refused" });
  const isUnlit = view === STRIP_PAGE_VIEW.unlit;
  const why = useHeldValue(lightWhyOf(light), trying);
  const whyCode = useHeldValue(light.detail, trying);

  // The device may be on under another address. It stays put through a try, as the note does.
  const silent = light.reason === LIGHT_REASON.NO_ANSWER || light.state === LIGHT_STATE.SILENT;
  const asksAddress = useHeldValue(primary && silent, trying);

  const [check, setCheck] = useState<{ status: WledCommandStatus; at: number } | null>(null);
  const [checkRunning, setChecking] = useState(false);
  const checking = useHeldFlag(checkRunning);
  const runCheck = async () => {
    const device: WledDeviceInfo = { ip, ledCount: ledCount ?? 0 };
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

  // One device is bound at a time: beside it there is nothing to try.
  const [askedBeside, setAskedBeside] = useState(false);
  const beside = askedBeside && isLetGo(light);
  // Answers before the try is over: the row says what comes of it.
  const retry = async () => {
    setAskedBeside(false);
    setRetrying(true);
    try {
      setAskedBeside((await retryOneLight(light.id)) === RETRY_LIGHT_STATUS.SWITCHED_OFF);
    } catch (error) {
      console.error("[LumaSync] trying the WLED device again failed:", error);
    } finally {
      setRetrying(false);
    }
  };

  // `retry_light` refuses one that is switched off: the user's own connect binds it and turns it on, in the
  // place of the strip that was.
  const connect = async () => {
    const status = await connector.connect(ip, wled.markConnected);
    setConnectFailure(status.code === WLED_STATUS.CONNECT_OK ? null : status);
  };

  const forget = useStripForget(light.id, name);

  const action =
    view.action === "flash" ? (
      <StripFlash
        stripId={light.id}
        label={isUnlit ? "retry" : "flash"}
        primary={isUnlit}
        onProblem={setFlashProblem}
        auto={autoFlash}
        onAutoDone={onAutoFlashDone}
      />
    ) : view.action === "connect" || view.action === "retry" ? (
      <RowButton primary onClick={() => void (out ? connect() : retry())} data-testid="strip-connect">
        {t(view.action === "retry" ? "device:strip.action.retry" : "device:strip.action.connect")}
      </RowButton>
    ) : null;

  // The letting-go action last, as on the Hue page.
  const menuItems = [
    ...(onNavigateToRoomMap ? [{ id: "map", label: t("device:strip.action.openInMap"), onSelect: onNavigateToRoomMap }] : []),
    forget.item,
  ];

  return (
    <section className={pageStyles.page} hidden={!isActive} aria-labelledby={headingId} data-testid="wled-strip-page">
      <StripName stripId={light.id} name={name} renamed={light.name !== null} headingId={headingId} />
      <div className={pageStyles.rows}>
        <Reveal open>
          <DeviceStateRow
            label={t("device:strip.row.device")}
            hint={sink ? t("device:strip.wledProtocol", { protocol: sink.protocol.toUpperCase(), port: sink.port }) : undefined}
            value={ip}
            testId="strip-controller"
            stateKey={view.word}
            word={t(view.word)}
            tone={view.tone}
            stateTestId="strip-state"
            actions={action}
            menu={{ label: t("device:strip.action.more", { name }), items: menuItems, testId: "strip-more" }}
          >
            <Reveal open={why !== null}>{why ? <LightWhyNote why={why} code={whyCode} /> : null}</Reveal>
            <Reveal open={failure !== null}>
              {failure ? <WledCodedNote status={failure} testId="wled-connect-failed" /> : null}
            </Reveal>
            <Reveal open={beside}>{beside ? <RowNote tone="status" testId="wled-beside">{t("device:strip.oneWled")}</RowNote> : null}</Reveal>
            <Reveal open={flashProblem !== null}>
              {flashProblem ? (
                <RowNote tone="error" testId="strip-flash-problem">
                  {t(FLASH_PROBLEM_KEYS[flashProblem])}
                </RowNote>
              ) : null}
            </Reveal>
            {forget.note}
            <Reveal open={isUnlit}>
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
              blocked={trying}
              deps={connectDeps}
            />
          ) : null}
        </Reveal>

        <Reveal open>
          <SettingRow
            label={t("device:strip.row.ledCount")}
            value={ledCount === null ? undefined : t("device:strip.ledCountValue", { count: ledCount })}
            testId="strip-led-count"
          />
        </Reveal>

        <Reveal open>
          <StripLayoutRow
            layout={light.layout}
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
