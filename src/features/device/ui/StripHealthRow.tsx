import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowButton, SettingRow } from "@/shared/ui/SettingRow/SettingRow";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";

/** The last check: passed at a time, with the port alone when the firmware cannot answer; what was
 *  wrong in the value, with why under the row; or nothing wrong and nothing heard either, which is
 *  neither. */
export type HealthResult =
  | { passedAt: number; portOnly?: boolean }
  | { problem: string; note: ReactNode }
  | { unconfirmed: string; note: ReactNode };

interface StripHealthRowProps {
  hint: string;
  result: HealthResult | null;
  checking: boolean;
  /** Without a connection there is nothing to check: the row keeps its result, not a dead button. */
  canCheck: boolean;
  /** Something else holds the device. */
  blocked?: boolean;
  /** Why the check just asked for was not run; takes the place of the last one's failure. */
  notRun?: ReactNode;
  onCheck: () => void;
}

/** A strip's health: when it last passed, or what failed, and a button to check again. */
export function StripHealthRow({
  hint,
  result,
  checking,
  canCheck,
  blocked = false,
  notRun = null,
  onCheck,
}: StripHealthRowProps) {
  const { t, i18n } = useTranslation();
  const explained = result !== null && "note" in result ? result : null;
  const value =
    result === null
      ? t("device:strip.health.never")
      : "problem" in result
        ? result.problem
        : "unconfirmed" in result
          ? result.unconfirmed
          : t(result.portOnly ? "device:strip.health.portWorks" : "device:strip.health.passed", {
              time: new Date(result.passedAt).toLocaleTimeString(i18n?.language, { hour: "2-digit", minute: "2-digit" }),
            });

  return (
    <SettingRow
      label={t("device:strip.row.health")}
      hint={hint}
      value={<span data-testid="strip-health-value">{value}</span>}
      testId="strip-health"
      control={
        !canCheck ? null : (
          <RowButton
            disabled={blocked || checking}
            aria-busy={checking || undefined}
            onClick={onCheck}
            data-testid="strip-health-run"
          >
            <StateSwap
              fit
              state={checking ? "busy" : result === null ? "idle" : "again"}
              faces={{
                idle: t("device:strip.action.check"),
                again: t("device:strip.action.checkAgain"),
                busy: t("device:strip.action.checking"),
              }}
            />
          </RowButton>
        )
      }
    >
      <Reveal open={explained !== null && !checking && notRun === null}>{explained?.note ?? null}</Reveal>
      <Reveal open={notRun !== null}>{notRun}</Reveal>
    </SettingRow>
  );
}
