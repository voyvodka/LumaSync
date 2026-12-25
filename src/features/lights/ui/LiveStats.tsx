import { useTranslation } from "react-i18next";

import { useRuntimeTelemetry } from "@/features/telemetry/hooks/useRuntimeTelemetry";
import styles from "./LiveStats.module.css";

/**
 * Stats for nerds, after the words they stand beside: the rate and, where there is room (`full`), the
 * time each frame takes. Mounted only while asked for, which is what stops the poll. The colour says
 * whether the output keeps up, not how high the number is: capture counts distinct frames, so a still
 * screen reads low with nothing wrong.
 */
export function LiveStats({ full = false }: { full?: boolean }) {
  const { t } = useTranslation();
  const { fps, latencyMs, health } = useRuntimeTelemetry();
  if (fps === null) return null;
  const rate = Math.round(fps);
  return (
    <span
      className={styles.stats}
      data-health={full ? (health ?? undefined) : undefined}
      title={full ? t("lights:stats.hint") : undefined}
      data-testid="live-stats"
    >
      {" · "}
      {full && health === "behind" ? t("lights:stats.rateLow", { fps: rate }) : t("lights:stats.rate", { fps: rate })}
      {full && latencyMs !== null ? ` · ${t("lights:stats.latency", { ms: Math.round(latencyMs) })}` : null}
    </span>
  );
}
