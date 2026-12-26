import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { wledAddressError } from "@/features/device/model/wledStatus";
import { makerName } from "@/features/lights/model/lights";
import type { LightBrand, LightSettings } from "@/shared/contracts/lights";
import { useHeldFlag } from "@/shared/lib/useHeldFlag";
import { ChoiceStrip } from "@/shared/ui/ChoiceStrip/ChoiceStrip";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";

import type { TypedLight } from "../model/addStep";
import { isCount } from "../model/lightNumber";
import { infoOf, isTyped } from "../model/brandCatalogue";
import styles from "./AddLight.module.css";
import { StepPage } from "./StepPage";

type Field = "address" | "zones" | "universe";

interface LightDetailsProps {
  brand: LightBrand;
  /** It was found, and lacks this alone. */
  lacks: "zones" | "universe" | null;
  typed: TypedLight;
  /** The last try lit nothing. */
  isDark: boolean;
  isBusy: boolean;
  /** What went wrong, in one line; `null` when it went on. */
  onSubmit: (typed: TypedLight, settings: LightSettings) => Promise<string | null>;
}

/** What a light cannot say of itself: where it is, and how many LEDs it has. */
export function LightDetails({ brand, lacks, typed: first, isDark, isBusy, onSubmit }: LightDetailsProps) {
  const { t } = useTranslation();
  const saysId = useId();
  const [typed, setTyped] = useState(first);
  const [wrong, setWrong] = useState<Field | null>(null);
  const [says, setSays] = useState<string | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  const busy = useHeldFlag(isAsking || isBusy);
  const { asks } = infoOf(brand);
  const never = isTyped(brand);
  const fields: Field[] = lacks ? [lacks] : ["address", ...(never ? asks.filter((each) => each === "zones" || each === "universe") : [])];
  const hasFirmware = lacks === null && asks.includes("variant");
  const isFailed = says !== null || isDark;

  const change = (patch: Partial<TypedLight>) => {
    setTyped((was) => ({ ...was, ...patch }));
    setWrong(null);
    setSays(null);
  };
  const submit = async () => {
    if (busy) return;
    const bad = fields.find((field) => (field === "address" ? wledAddressError(typed.address) !== null : !isCount(typed[field])));
    setWrong(bad ?? null);
    if (bad) {
      setSays(t(bad === "address" ? "device:page.wled.invalidIp" : "setup:details.number"));
      return;
    }
    setIsAsking(true);
    const settings: LightSettings = {
      ...(fields.includes("zones") ? { zones: Number(typed.zones) } : {}),
      ...(fields.includes("universe") ? { universe: Number(typed.universe) } : {}),
      ...(hasFirmware && typed.firmware !== "other" ? { variant: typed.firmware } : {}),
    };
    const problem = await onSubmit({ ...typed, address: typed.address.trim() }, settings);
    setIsAsking(false);
    setSays(problem);
  };

  const LABEL = { address: t("setup:address.label"), zones: t("device:strip.row.ledCount"), universe: t("setup:details.universe") };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      noValidate
    >
      <StepPage
        picture={lacks ? "count" : "chip"}
        look={isFailed && !busy ? "over" : "waits"}
        says={says ?? t(isDark ? "setup:details.dark" : lacks ? "setup:details.count" : "setup:details.address")}
        why={says === null && isDark ? t(lacks ? "setup:details.checkCount" : "setup:details.check") : null}
      >
        {hasFirmware ? (
          <span className={styles.wholeLine}>
            <ChoiceStrip
              label={t("setup:details.firmware")}
              value={typed.firmware}
              onChange={(firmware) => change({ firmware })}
              testIdPrefix="firmware-"
              options={[
                { value: "drgb", label: makerName(brand, "drgb") },
                { value: "tasmota", label: makerName(brand, "tasmota") },
                { value: "other", label: t("setup:details.other") },
              ]}
            />
          </span>
        ) : null}
        {fields.map((field) => (
          <label key={field} className={styles.field} data-short={field !== "address" || undefined}>
            {LABEL[field]}
            <input
              className={pageStyles.input}
              value={typed[field]}
              onChange={(event) => change({ [field]: event.target.value })}
              aria-invalid={wrong === field || (isDark && says === null) || undefined}
              aria-describedby={saysId}
              inputMode={field === "address" ? "decimal" : "numeric"}
              placeholder={field === "address" ? "192.168.1.42" : undefined}
              spellCheck={false}
              autoComplete="off"
              data-testid={`details-${field}`}
            />
          </label>
        ))}
        <RowButton type="submit" primary aria-disabled={busy || undefined} aria-busy={busy || undefined} data-testid="details-submit">
          <StateSwap
            fit
            state={busy ? "busy" : isFailed ? "again" : "idle"}
            faces={{ idle: t("setup:light"), busy: t("setup:opening"), again: t("device:strip.action.retry") }}
          />
        </RowButton>
      </StepPage>
      <span id={saysId} className="sr-only">
        {says}
      </span>
    </form>
  );
}
