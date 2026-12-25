import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import { RowNote } from "@/shared/ui/SettingRow/SettingRow";

import { codedFailureCopy } from "../deviceStatusCard";
import { wledStatusKey } from "../model/wledStatus";
import type { UseDeviceConnectionResult } from "../useDeviceConnection";
import styles from "./StripPage.module.css";

/** Whether the last connect of `port` failed: the controller's card is about the port it selected. */
export function connectFailedOn(device: UseDeviceConnectionResult, port: string): boolean {
  return device.statusCard?.variant === "error" && device.selectedPort === port && !device.isConnecting;
}

interface CodedFailure {
  code: string;
  message: string;
  details?: string | null;
}

/**
 * Why a strip is not lighting, in one short line, with what to do, Rust's own detail (an OS error,
 * kept verbatim) and the code behind one ⓘ: the state word says where it stands, this says why.
 */
export function CodedNote({ failure, testId }: { failure: CodedFailure; testId?: string }) {
  const { t } = useTranslation();
  const card = codedFailureCopy(failure.code, failure.details ?? undefined);
  return (
    <RowNote tone="error" testId={testId}>
      {t(card.titleKey)}{" "}
      <InfoTip label={t("device:strip.codeTip")}>
        {t(card.bodyKey)}
        {card.details ? <span className={styles.detail} data-selectable> {card.details}</span> : null}{" "}
        <span className={styles.code} data-testid="strip-fault-code">
          {t("device:strip.codeLabel")} <code>{failure.code}</code>
        </span>
      </InfoTip>
    </RowNote>
  );
}

/** Why a saved strip is not lighting: the row's sentence, and behind the ⓘ what Rust has of it. A WLED
 *  device's own answer says more than "it doesn't answer", which it may well have done. */
export function LightWhyNote({ why, code, details = null }: { why: TranslationKey; code: string | null; details?: string | null }) {
  const { t } = useTranslation();
  const line = code === null ? null : wledStatusKey(code);
  return (
    <RowNote tone="error" testId="strip-why">
      {t(line ?? why)}
      {code === null ? null : (
        <>
          {" "}
          <InfoTip label={t("device:strip.codeTip")}>
            {details ? <span className={styles.detail} data-selectable>{details} </span> : null}
            <span className={styles.code} data-testid="strip-fault-code">
              {t("device:strip.codeLabel")} <code>{code}</code>
            </span>
          </InfoTip>
        </>
      )}
    </RowNote>
  );
}

/** A WLED answer that stopped something: its words, and the code behind one ⓘ. */
export function WledCodedNote({ status, testId }: { status: CodedFailure; testId?: string }) {
  const { t } = useTranslation();
  const key = wledStatusKey(status.code);
  return (
    <RowNote tone="error" testId={testId}>
      {key ? t(key) : status.message}{" "}
      <InfoTip label={t("device:strip.codeTip")}>
        {status.details ? <span className={styles.detail} data-selectable>{status.details} </span> : null}
        <span className={styles.code} data-testid="strip-fault-code">
          {t("device:strip.codeLabel")} <code>{status.code}</code>
        </span>
      </InfoTip>
    </RowNote>
  );
}

/** What to check when a strip did not light, most likely first. */
export function UnlitHelp() {
  const { t } = useTranslation();
  return (
    <div className={styles.help} data-testid="strip-unlit-help">
      <p>{t("device:strip.flash.help.title")}</p>
      <ol>
        <li>{t("device:strip.flash.help.ground")}</li>
        <li>{t("device:strip.flash.help.data")}</li>
        <li>{t("device:strip.flash.help.firmware")}</li>
      </ol>
    </div>
  );
}
