import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { LIGHT_REASON, LIGHT_STATE, type LightRow } from "@/shared/contracts/lights";
import { isLetGo, lightWhyOf } from "@/features/lights/model/lightState";
import { retryOneLight } from "@/features/lights/state/lightCommands";
import { useHeldFlag, useHeldValue } from "@/shared/lib/useHeldFlag";
import { DeviceStateRow } from "@/shared/ui/DeviceStateRow/DeviceStateRow";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowButton, RowNote, SettingRow } from "@/shared/ui/SettingRow/SettingRow";

import { STRIP_PAGE_VIEW, stripViewOf } from "../model/stripState";
import { FLASH_PROBLEM_KEYS, useStripUnlit, type FlashOutcome } from "../state/stripFlash";
import type { LightAdding } from "../state/useLightAdding";
import { useSavedWledSink } from "../useSavedWledSink";
import { WledAddressRow } from "./AddStripRows";
import { StripFlash } from "./StripFlash";
import { ColorCorrectionRow } from "./ColorCorrectionRow";
import { StripLayoutRow } from "./StripLayoutRow";
import { StripName } from "./StripName";
import { useStripForget } from "./useStripForget";
import { LightWhyNote, UnlitHelp } from "./StripNotes";
import { StripSwitch, switchHint } from "./StripSwitch";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";

export interface WledStripPageProps {
  isActive: boolean;
  /** The row of a WLED device. */
  light: LightRow;
  /** Its address. */
  ip: string;
  name: string;
  adding: LightAdding;
  onSwitch: (on: boolean) => Promise<void>;
  onNavigateToLedSetup?: () => void;
  /** The captured display, named when there is more than one; for the Layout row. */
  capturedDisplay?: string | null;
  onNavigateToRoomMap?: () => void;
  /** Opens the page that gives the strip another device. */
  onChangeDevice: () => void;
  autoFlash?: boolean;
  onAutoFlashDone?: () => void;
}

/**
 * A WLED strip's page: its state in a word, the one thing to do about it and its switch, the LED count the
 * device reports, and its layout. WLED owns its chip and colour order, so there are no hardware rows.
 */
export function WledStripPage({
  isActive,
  light,
  ip,
  name,
  adding,
  onSwitch,
  onNavigateToLedSetup,
  capturedDisplay = null,
  onNavigateToRoomMap,
  onChangeDevice,
  autoFlash = false,
  onAutoFlashDone,
}: WledStripPageProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const ledCount = light.deviceZones;
  const sink = useSavedWledSink(ip);
  const unlit = useStripUnlit(light.id);
  const [retrying, setRetrying] = useState(false);
  const trying = useHeldFlag(retrying || light.state === LIGHT_STATE.OPENING);
  const [flashProblem, setFlashProblem] = useState<Exclude<FlashOutcome, "lit"> | null>(null);
  const view = stripViewOf(light, { trying, unlit, firmwareMismatch: false });
  const isUnlit = view === STRIP_PAGE_VIEW.unlit;
  const why = useHeldValue(lightWhyOf(light), trying);
  const whyCode = useHeldValue(light.detail, trying);

  // The device may be on under another address. It stays put through a try, as the note does.
  const silent = light.reason === LIGHT_REASON.NO_ANSWER || light.state === LIGHT_STATE.SILENT;
  const asksAddress = useHeldValue(silent, trying);

  // Answers before the try is over: the row says what comes of it. One that was let go of for another device
  // is on in a file edited by hand alone, and its switch puts it in that one's place.
  const retry = async () => {
    setRetrying(true);
    try {
      await (isLetGo(light) ? onSwitch(true) : retryOneLight(light.id));
    } catch (error) {
      console.error("[LumaSync] trying the WLED device again failed:", error);
    } finally {
      setRetrying(false);
    }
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
      <RowButton primary onClick={() => void retry()} data-testid="strip-connect">
        {t(view.action === "retry" ? "device:strip.action.retry" : "device:strip.action.connect")}
      </RowButton>
    ) : null;

  // The letting-go action last, as on the Hue page.
  const menuItems = [
    ...(onNavigateToRoomMap ? [{ id: "map", label: t("device:strip.action.openInMap"), onSelect: onNavigateToRoomMap }] : []),
    { id: "change", label: t("device:strip.action.changeController"), onSelect: onChangeDevice },
    forget.item,
  ];

  return (
    <section className={pageStyles.page} hidden={!isActive} aria-labelledby={headingId} data-testid="wled-strip-page">
      <StripName stripId={light.id} name={name} renamed={light.name !== null} headingId={headingId} />
      <div className={pageStyles.rows}>
        <Reveal open>
          <DeviceStateRow
            label={t("device:strip.row.device")}
            hint={switchHint(t, sink ? t("device:strip.wledProtocol", { protocol: sink.protocol.toUpperCase(), port: sink.port }) : undefined)}
            value={ip}
            testId="strip-controller"
            stateKey={view.word}
            word={t(view.word)}
            tone={view.tone}
            stateTestId="strip-state"
            actions={action}
            power={<StripSwitch on={light.on} name={name} onSwitch={onSwitch} />}
            menu={{ label: t("device:strip.action.more", { name }), items: menuItems, testId: "strip-more" }}
          >
            <Reveal open={why !== null}>{why ? <LightWhyNote why={why} code={whyCode} /> : null}</Reveal>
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
            <WledAddressRow moves into={light.id} adding={adding} primary={false} blocked={trying} />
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
            tape={light.tape}
            primary={view.action === "flash"}
            display={capturedDisplay}
            onOpen={onNavigateToLedSetup}
          />
        </Reveal>

        <Reveal open>
          <ColorCorrectionRow />
        </Reveal>
      </div>
    </section>
  );
}
