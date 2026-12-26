import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { reportOnLight } from "@/features/lights/state/lightCommands";
import { LIGHT_SEEN, REPORT_LIGHT_STATUS, type LightId, type LightSeen } from "@/shared/contracts/lights";
import { buildLightReportUrl } from "@/shared/lib/issueReport";
import { useCopyText } from "@/shared/lib/useCopyText";
import { ChoiceStrip } from "@/shared/ui/ChoiceStrip/ChoiceStrip";
import { RowButton, RowLink, RowNote } from "@/shared/ui/SettingRow/SettingRow";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";

import styles from "./BrandLight.module.css";

const SEEN = {
  [LIGHT_SEEN.DARK]: "device:light.report.dark",
  [LIGHT_SEEN.COLOURS]: "device:light.report.colours",
  [LIGHT_SEEN.LATE]: "device:light.report.late",
  [LIGHT_SEEN.STOPS]: "device:light.report.stops",
  [LIGHT_SEEN.OTHER]: "device:light.report.other",
} as const satisfies Record<LightSeen, string>;

/** What the user sees of a light, and the very text that would go with it: they read it, and send it themselves. */
export function ReportLight({ light, brand }: { light: LightId; brand: string }) {
  const { t } = useTranslation();
  const [seen, setSeen] = useState<LightSeen | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [isFailed, setIsFailed] = useState(false);
  const { state, copy } = useCopyText("the light's report");
  const latest = useRef<LightSeen | null>(null);
  useEffect(() => {
    if (seen === null) return;
    latest.current = seen;
    setIsFailed(false);
    reportOnLight(light, seen)
      .then((result) => {
        if (latest.current !== seen) return;
        setText(result.text);
        setIsFailed(result.status.code !== REPORT_LIGHT_STATUS.REPORTED);
      })
      .catch((error: unknown) => {
        console.error("[LumaSync] making the light's report failed:", error);
        if (latest.current === seen) setIsFailed(true);
      });
  }, [light, seen]);
  return (
    <div className={styles.report} data-testid="light-report">
      <ChoiceStrip
        label={t("device:light.report.title")}
        value={seen}
        onChange={setSeen}
        testIdPrefix="report-"
        options={Object.values(LIGHT_SEEN).map((value) => ({ value, label: t(SEEN[value]) }))}
      />
      {isFailed ? <RowNote tone="error">{t("device:light.report.failed")}</RowNote> : null}
      {text === null || isFailed ? null : (
        <>
          {/* English, as the tracker is. */}
          <pre className={styles.text} lang="en" data-selectable tabIndex={0} aria-label={t("device:light.report.title")} data-testid="light-report-text">
            {text}
          </pre>
          <div className={styles.sends}>
            <span>{t("device:light.report.without")}</span>
            <RowButton onClick={() => void copy(text)} data-testid="light-report-copy">
              <StateSwap fit state={state} faces={{ idle: t("device:light.report.copy"), copied: t("device:light.report.copied"), failed: t("device:light.report.notCopied") }} />
            </RowButton>
            <RowLink href={buildLightReportUrl(brand, text)} label={t("device:light.report.open")} testId="light-report-open" />
          </div>
        </>
      )}
    </div>
  );
}
