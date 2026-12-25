import { useId } from "react";
import { useTranslation } from "react-i18next";

import { lightWhyOf } from "@/features/lights/model/lightState";
import type { LightRow } from "@/shared/contracts/lights";
import { DeviceStateRow } from "@/shared/ui/DeviceStateRow/DeviceStateRow";

import { STRIP_PAGE_VIEW } from "../model/stripState";
import { LightWhyNote } from "./StripNotes";
import { StripName } from "./StripName";
import { useStripForget } from "./useStripForget";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";

/** A strip whose device a newer build added: what it is cannot be said, only why it stays dark. */
export function UnknownStripPage({ isActive, light, name }: { isActive: boolean; light: LightRow; name: string }) {
  const { t } = useTranslation();
  const headingId = useId();
  const forget = useStripForget(light.id, name);
  const why = lightWhyOf(light);
  const view = STRIP_PAGE_VIEW.needsUpdate;
  return (
    <section className={pageStyles.page} hidden={!isActive} aria-labelledby={headingId} data-testid="unknown-strip-page">
      <StripName stripId={light.id} name={name} renamed={light.name !== null} headingId={headingId} />
      <div className={pageStyles.rows}>
        <DeviceStateRow
          label={t("device:strip.row.device")}
          testId="strip-controller"
          stateKey={view.word}
          word={t(view.word)}
          tone={view.tone}
          stateTestId="strip-state"
          menu={{
            label: t("device:strip.action.more", { name }),
            testId: "strip-more",
            items: [forget.item],
          }}
        >
          {why ? <LightWhyNote why={why} code={light.detail} /> : null}
          {forget.note}
        </DeviceStateRow>
      </div>
    </section>
  );
}
