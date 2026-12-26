import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import { RowNote } from "@/shared/ui/SettingRow/SettingRow";

import { wledStatusKey } from "../model/wledStatus";
import styles from "./StripPage.module.css";

/** Why a strip is not lighting, or was not added: one sentence, and behind the ⓘ what Rust has of it. A WLED
 *  device's own answer says more than "it doesn't answer", which it may well have done. */
export function LightWhyNote({
  why,
  code,
  details = null,
  testId = "strip-why",
  tone = "error",
}: {
  why: TranslationKey;
  code: string | null;
  details?: string | null;
  testId?: string;
  tone?: "status" | "error";
}) {
  const { t } = useTranslation();
  const line = code === null ? null : wledStatusKey(code);
  return (
    <RowNote tone={tone} testId={testId}>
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
