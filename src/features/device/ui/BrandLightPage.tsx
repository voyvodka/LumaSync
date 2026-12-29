import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { HueOffBehaviorRow } from "@/features/hue/ui/HueOffBehaviorRow";
import type { TranslationKey } from "@/features/i18n/catalogue";
import { isThere, lightWhyOf, needsPlace } from "@/features/lights/model/lightState";
import { changeLight, retryOneLight, showFirewallSettings } from "@/features/lights/state/lightCommands";
import { LightLook } from "@/features/looks/ui/LookPicker";
import { FIREWALL_WISH, permitWishOf } from "@/features/setup/model/brandCatalogue";
import { PairLight } from "@/features/setup/ui/PairLight";
import { PermitLight } from "@/features/setup/ui/PermitLight";
import { LED_CHIP_TYPE, FIRMWARE_PROFILE } from "@/shared/contracts/device";
import type { HueOffBehavior } from "@/shared/contracts/hue";
import { LIGHT_REASON, LIGHT_STATE, UPDATE_LIGHT_STATUS, type LightBrand, type LightDevice, type LightRow } from "@/shared/contracts/lights";
import { useHeldFlag, useHeldValue } from "@/shared/lib/useHeldFlag";
import { BackButton } from "@/shared/ui/BackButton/BackButton";
import { DeviceStateRow } from "@/shared/ui/DeviceStateRow/DeviceStateRow";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowButton, RowNote, SettingRow } from "@/shared/ui/SettingRow/SettingRow";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";

import { brandViewOf, countAsked, deviceLine, infoOf } from "../model/brandLight";
import { FLASH_PROBLEM_KEYS, type FlashOutcome } from "../state/stripFlash";
import type { LightAdding } from "../state/useLightAdding";
import { BlinkButton } from "./BlinkButton";
import styles from "./BrandLight.module.css";
import { LightNumberRow } from "./LightNumberRow";
import { ReportLight } from "./ReportLight";
import { ChipRow, ColorOrderRow, saveHardware } from "./StripHardwareRows";
import { StripName } from "./StripName";
import { LightWhyNote } from "./StripNotes";
import { StripSwitch } from "./StripSwitch";
import { useStripForget } from "./useStripForget";
import { WledAddressRow } from "./WledAddressRow";

/** A light of another brand that this build drives. */
export type BrandLightRow = LightRow & { brand: LightBrand; device: LightDevice };
export const isBrandLight = (light: LightRow): light is BrandLightRow => light.brand !== null && light.device !== null;

export interface BrandLightPageProps {
  isActive: boolean;
  light: BrandLightRow;
  name: string;
  adding: LightAdding;
  onSwitch: (on: boolean) => Promise<void>;
  /** To the room, where its place is. */
  onShowPlace?: () => void;
  onChangeDevice: () => void;
}

/** What the page has given way to. */
type Aside = "pair" | "permit" | "firewall" | "report" | null;

/** Which step lets us in to a light that is locked: its maker's app, or Windows' firewall. */
function permitOf({ reason }: Pick<LightRow, "reason">): "permit" | "firewall" | null {
  if (reason === LIGHT_REASON.ALLOW_IN_FIREWALL) return "firewall";
  return reason === LIGHT_REASON.ALLOW_LOCAL_CONTROL ? "permit" : null;
}

/**
 * The page of a light of another brand: how it is, where it stands and what an Off does to it. What only its brand has
 * comes after that, and only where the light cannot say it itself.
 */
export function BrandLightPage({ isActive, light, name, adding, onSwitch, onShowPlace, onChangeDevice }: BrandLightPageProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const [aside, setAside] = useState<Aside>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  // The button that was pressed went with what the page showed before, and focus with it.
  const seenAside = useRef(aside);
  useEffect(() => {
    if (seenAside.current === aside) return;
    seenAside.current = aside;
    headingRef.current?.focus();
  }, [aside]);
  const back = () => setAside(null);

  // It let us in: the row says so before the page does.
  const isAskedAgain = light.state === LIGHT_STATE.OPENING;
  const locked = permitOf(light);
  if ((aside === "permit" || aside === "firewall") && !isAskedAgain && aside !== locked) setAside(locked);

  if (aside !== null) {
    return (
      <section className={pageStyles.page} hidden={!isActive} aria-labelledby={headingId} data-testid="brand-light-aside">
        <div className={styles.head}>
          <BackButton label={t("setup:back")} onClick={back} testId="brand-light-back" />
          <h1 ref={headingRef} id={headingId} tabIndex={-1}>
            {aside === "report" ? t("device:light.report.title") : name}
          </h1>
        </div>
        {/* Waited for only while it is looked at. */}
        {aside === "pair" && isActive ? <PairLight of={{ id: light.id }} onPaired={back} /> : null}
        {aside === "permit" ? (
          <PermitLight wish={permitWishOf(light.brand)} isBusy={isAskedAgain} onTry={() => void retry(light.id)} />
        ) : null}
        {aside === "firewall" ? (
          <PermitLight wish={FIREWALL_WISH} isBusy={isAskedAgain} onOpen={showFirewallSettings} onTry={() => void retry(light.id)} />
        ) : null}
        {aside === "report" ? <ReportLight light={light.id} brand={infoOf(light.brand).label} /> : null}
      </section>
    );
  }
  return (
    <section className={pageStyles.page} hidden={!isActive} aria-labelledby={headingId} data-testid="brand-light-page">
      <StripName stripId={light.id} name={name} renamed={light.name !== null} headingId={headingId} headingRef={headingRef} mark={<LightLook light={light} name={name} />} />
      <div className={pageStyles.rows}>
        <DeviceRow light={light} name={name} onSwitch={onSwitch} onAside={setAside} onChangeDevice={onChangeDevice} />
        <PlaceRow light={light} onShow={onShowPlace} />
        <OffRow light={light} />
        <OwnRows light={light} adding={adding} />
      </div>
    </section>
  );
}

const retry = (id: LightRow["id"]) =>
  retryOneLight(id).catch((error: unknown) => console.error("[LumaSync] trying the light again failed:", error));

function DeviceRow({
  light,
  name,
  onSwitch,
  onAside,
  onChangeDevice,
}: Pick<BrandLightPageProps, "light" | "name" | "onSwitch" | "onChangeDevice"> & { onAside: (aside: Aside) => void }) {
  const { t } = useTranslation();
  const [isRetrying, setIsRetrying] = useState(false);
  const [problem, setProblem] = useState<Exclude<FlashOutcome, "lit"> | null>(null);
  const trying = useHeldFlag(isRetrying || light.state === LIGHT_STATE.OPENING);
  const view = brandViewOf(light, trying);
  const forget = useStripForget(light.id, name, "device:strip.forgetLightFailed", "device:light.forgetConfirm");
  // Nothing is wrong with one that is off, and its last trouble would read as if there were.
  const why = useHeldValue(light.state === LIGHT_STATE.OFF ? null : (whyOf(light) ?? lightWhyOf(light)), trying);
  const code = useHeldValue(light.detail, trying);
  const info = infoOf(light.brand);
  const again = async () => {
    setIsRetrying(true);
    await retry(light.id);
    setIsRetrying(false);
  };
  const act = (label: string, onClick: () => void) => (
    <RowButton primary onClick={onClick} data-testid="light-action">
      {label}
    </RowButton>
  );
  const actions = {
    blink: <BlinkButton light={light.id} onProblem={setProblem} />,
    retry: act(t("device:strip.action.retry"), () => void again()),
    take: act(t("device:light.take"), () => void again()),
    pair: act(t("setup:connect"), () => onAside("pair")),
    permit: act(t("device:light.showHow"), () => onAside(permitOf(light))),
  };
  const hint = [t("device:light.switchHint"), info.signsOut ? t("device:light.signsOut", { brand: info.label }) : null, light.address];
  return (
    <Reveal open>
      <DeviceStateRow
        label={t("device:strip.row.device")}
        hint={hint.filter(Boolean).join(" ")}
        value={deviceLine(light)}
        testId="light-device"
        stateKey={view.word}
        word={t(view.word)}
        tone={view.tone}
        stateTestId="light-state"
        actions={view.action === null ? null : actions[view.action]}
        power={<StripSwitch on={light.on} name={name} onSwitch={onSwitch} />}
        menu={{
          label: t("device:strip.action.more", { name }),
          testId: "light-more",
          items: [
            { id: "change", label: t("device:light.changeDevice"), onSelect: onChangeDevice },
            { id: "report", label: t("device:light.report.title"), onSelect: () => onAside("report") },
            forget.item,
          ],
        }}
      >
        <Reveal open={why !== null}>{why ? <LightWhyNote why={why} code={code} tone="status" /> : null}</Reveal>
        <Reveal open={problem !== null}>
          {problem ? <RowNote tone="error">{t(problem === "notSent" ? "device:light.blinkNotSent" : FLASH_PROBLEM_KEYS[problem])}</RowNote> : null}
        </Reveal>
        {forget.note}
      </DeviceStateRow>
    </Reveal>
  );
}

/** Of two troubles Hue has a page of its own, so the words for every light leave them out. */
function whyOf({ reason, state }: LightRow): TranslationKey | null {
  if (state === LIGHT_STATE.TAKEN) return "device:light.why.otherApp";
  return reason === LIGHT_REASON.NEEDS_PAIRING ? "device:light.why.needsPairing" : null;
}

/** Where it stands. The room is where that is said; here it is only shown. */
function PlaceRow({ light, onShow }: { light: BrandLightRow; onShow?: () => void }) {
  const { t } = useTranslation();
  const hasPlace = !needsPlace(light);
  const where = light.device.inRoom ? "device:light.place.room" : hasPlace ? "device:light.place.screen" : "device:light.place.none";
  const isNext = !hasPlace && (light.state === LIGHT_STATE.LIT || light.state === LIGHT_STATE.READY) && light.reason === null;
  return (
    <Reveal open>
      <SettingRow
        label={t("device:light.place.label")}
        value={t(where)}
        testId="light-place"
        control={
          onShow ? (
            <RowButton primary={isNext} onClick={onShow} data-testid="light-show-place">
              {t(hasPlace ? "device:light.place.see" : "device:light.place.show")} <span aria-hidden="true">›</span>
            </RowButton>
          ) : undefined
        }
      />
    </Reveal>
  );
}

/** Only a light that knows how it was has something to go back to. */
function OffRow({ light }: { light: BrandLightRow }) {
  const { t } = useTranslation();
  const [isFailed, setIsFailed] = useState(false);
  const choose = (afterOff: HueOffBehavior) => {
    setIsFailed(false);
    changeLight(light.id, { afterOff }).then(
      (code) => setIsFailed(code !== UPDATE_LIGHT_STATUS.UPDATED),
      (error: unknown) => {
        console.error("[LumaSync] saving what an Off does to the light failed:", error);
        setIsFailed(true);
      },
    );
  };
  return (
    <Reveal open={light.afterOff !== null}>
      {light.afterOff === null ? null : (
        <>
          <HueOffBehaviorRow value={light.afterOff} onChange={choose} label={t("device:light.afterOff")} />
          {isFailed ? <RowNote tone="error">{t("device:light.notSaved")}</RowNote> : null}
        </>
      )}
    </Reveal>
  );
}

/** What the light cannot say of itself, and what its brand's entry lets the user set. */
function OwnRows({ light, adding }: Pick<BrandLightPageProps, "light" | "adding">) {
  const { t } = useTranslation();
  const { asks, hardware, way, byAddress } = infoOf(light.brand);
  const [isChipFailed, setIsChipFailed] = useState(false);
  const count = countAsked(light);
  // Whatever takes a colour order is made of LEDs; the rest has parts of its maker's own.
  const inSections = hardware.length === 0;
  const trying = light.state === LIGHT_STATE.OPENING;
  // The others are found again where they went.
  const asksAddress = byAddress && way === "address";
  return (
    <>
      <Reveal open={asksAddress}>
        {asksAddress ? <WledAddressRow light={light.id} adding={adding} blocked={trying} of={{ brand: light.brand, settings: light.device.settings, address: light.address }} /> : null}
      </Reveal>
      <Reveal open={count !== null}>
        {count === null ? null : (
          <LightNumberRow
            light={light.id}
            field="zones"
            label={t(inSections ? "device:light.sections" : "device:strip.row.ledCount")}
            hint={inSections ? t("device:light.sectionsHint") : undefined}
            ask={inSections ? t("device:light.sectionsAsk") : undefined}
            value={light.deviceZones}
            choices={count.choices}
          />
        )}
      </Reveal>
      <Reveal open={asks.includes("universe")}>
        {asks.includes("universe") ? <LightNumberRow light={light.id} field="universe" label={t("setup:details.universe")} value={light.device.settings.universe ?? null} /> : null}
      </Reveal>
      <Reveal open={hardware.includes("chipType")}>
        {hardware.includes("chipType") ? (
          <>
            <ChipRow
              chip={light.hardware.chipType ?? LED_CHIP_TYPE.WS2812B_GRB}
              profile={FIRMWARE_PROFILE.LUMASYNC_V1}
              advertisedLayout={undefined}
              onChange={(chipType) => {
                setIsChipFailed(false);
                saveHardware(light.id, { chipType }).catch(() => setIsChipFailed(true));
              }}
            />
            {isChipFailed ? <RowNote tone="error">{t("device:light.notSaved")}</RowNote> : null}
          </>
        ) : null}
      </Reveal>
      <Reveal open={hardware.includes("colorOrder")}>
        {hardware.includes("colorOrder") ? (
          <ColorOrderRow
            stripId={light.id}
            order={light.hardware.colorOrder ?? light.device.colorOrder}
            canIdentify={light.on && isThere(light)}
          />
        ) : null}
      </Reveal>
    </>
  );
}
