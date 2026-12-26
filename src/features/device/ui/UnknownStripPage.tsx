import { useId } from "react";
import { useTranslation } from "react-i18next";

import { lightViewOf, lightWhyOf } from "@/features/lights/model/lightState";
import { brandName } from "@/features/lights/model/lights";
import type { LightRow } from "@/shared/contracts/lights";
import { DeviceStateRow } from "@/shared/ui/DeviceStateRow/DeviceStateRow";

import { LightWhyNote } from "./StripNotes";
import { StripName } from "./StripName";
import { useStripForget } from "./useStripForget";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";

/** A light this build does not drive, one a newer build added or of a brand it does not offer: only why it stays
 *  dark can be said, and it can be renamed and forgotten. */
export function UnknownStripPage({ isActive, light, name }: { isActive: boolean; light: LightRow; name: string }) {
  const { t } = useTranslation();
  const headingId = useId();
  const forget = useStripForget(light.id, name, "device:strip.forgetLightFailed");
  const why = lightWhyOf(light);
  const { word } = lightViewOf(light);
  // Its heading says the brand until it is given a name.
  const brand = light.name !== null && light.brand !== null ? brandName(light.brand, t) : null;
  return (
    <section className={pageStyles.page} hidden={!isActive} aria-labelledby={headingId} data-testid="unknown-strip-page">
      <StripName stripId={light.id} name={name} renamed={light.name !== null} headingId={headingId} />
      <div className={pageStyles.rows}>
        <DeviceStateRow
          label={t("device:strip.row.device")}
          testId="strip-controller"
          value={[brand, light.address].filter((part) => part !== null).join(" · ") || undefined}
          stateKey={word}
          word={t(word)}
          tone="warn"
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
