import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { LIGHT_BRAND, type LightId } from "@/shared/contracts/lights";
import { useHeldValue } from "@/shared/lib/useHeldFlag";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowButton, RowNote, SettingRow } from "@/shared/ui/SettingRow/SettingRow";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";

import { wledAddressError } from "../model/wledStatus";
import { ADDRESS_ROW, type LightAdding } from "../state/useLightAdding";
import { LightWhyNote } from "./StripNotes";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";

interface WledAddressRowProps {
  adding: LightAdding;
  /** The light whose device is on under another address. */
  light: LightId;
  /** Something else is at work on the light. */
  blocked: boolean;
}

/** The new address of a WLED device that no longer answers at its old one. */
export function WledAddressRow({ adding, light, blocked }: WledAddressRowProps) {
  const { t } = useTranslation();
  const errorId = useId();
  const [address, setAddress] = useState("");
  const [invalid, setInvalid] = useState<ReturnType<typeof wledAddressError>>(null);
  const busy = adding.busy === ADDRESS_ROW;
  const held = blocked || (adding.busy !== null && !busy);
  const problem = useHeldValue(adding.problems[ADDRESS_ROW] ?? null, busy);

  const submit = async () => {
    const error = wledAddressError(address);
    setInvalid(error);
    adding.forgetProblem(ADDRESS_ROW);
    if (error) return;
    const outcome = await adding.addAt(address.trim(), light, { brand: LIGHT_BRAND.WLED });
    if (outcome !== null && outcome.kind !== "problem") setAddress("");
  };

  return (
    <SettingRow
      label={t("device:strip.add.newAddress")}
      hint={t("device:strip.add.newAddressHint")}
      testId="wled-address"
      control={
        <>
          <input
            className={pageStyles.input}
            value={address}
            onChange={(event) => {
              setAddress(event.target.value);
              setInvalid(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !busy && !held) {
                event.preventDefault();
                void submit();
              }
            }}
            placeholder={t("device:page.wled.manualIpPlaceholder")}
            aria-label={t("device:page.wled.manualIp")}
            aria-describedby={invalid ? errorId : undefined}
            aria-invalid={invalid ? true : undefined}
            spellCheck={false}
            autoComplete="off"
            inputMode="decimal"
            data-testid="wled-address-input"
          />
          <RowButton
            disabled={held || busy || address.trim() === ""}
            aria-busy={busy || undefined}
            onClick={() => void submit()}
            data-testid="wled-address-add"
          >
            <StateSwap
              fit
              state={busy ? "busy" : "idle"}
              faces={{ idle: t("device:strip.action.connect"), busy: t("device:strip.state.connecting") }}
            />
          </RowButton>
        </>
      }
    >
      <Reveal open={invalid !== null}>
        {invalid ? (
          <RowNote tone="error">
            <span id={errorId}>{t(invalid)}</span>
          </RowNote>
        ) : null}
      </Reveal>
      <Reveal open={problem !== null}>
        {problem ? <LightWhyNote why={problem.message} code={problem.code} testId="wled-address-failed" /> : null}
      </Reveal>
    </SettingRow>
  );
}
