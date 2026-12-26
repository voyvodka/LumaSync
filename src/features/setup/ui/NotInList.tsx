import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { wledAddressError } from "@/features/device/model/wledStatus";
import { useHeldFlag } from "@/shared/lib/useHeldFlag";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";

import styles from "./AddLight.module.css";

interface NotInListProps {
  /** Asks who is at an address. The line to say when it is nobody, else `null`. */
  onAsk: (address: string) => Promise<string | null>;
  /** Something is being added. */
  isBlocked: boolean;
  /** What turned up since the page opened, and the USB devices LumaSync does not know. */
  children: ReactNode;
}

/** For a light the list does not show: its address, and the USB devices that are not among the lights. */
export function NotInList({ onAsk, isBlocked, children }: NotInListProps) {
  const { t } = useTranslation();
  const saysId = useId();
  const [address, setAddress] = useState("");
  const [says, setSays] = useState<string | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  const busy = useHeldFlag(isAsking);
  const isOff = busy || isBlocked || address.trim() === "";

  const ask = async () => {
    if (isOff) return;
    const error = wledAddressError(address);
    setSays(error === null ? null : t(error));
    if (error !== null) return;
    setIsAsking(true);
    const nobody = await onAsk(address.trim());
    setIsAsking(false);
    setSays(nobody);
  };

  return (
    <>
      <div className={styles.address}>
        <input
          className={pageStyles.input}
          value={address}
          onChange={(event) => {
            setAddress(event.target.value);
            setSays(null);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            void ask();
          }}
          placeholder={t("setup:address.placeholder")}
          aria-label={t("setup:address.label")}
          aria-describedby={saysId}
          aria-invalid={says === null ? undefined : true}
          spellCheck={false}
          autoComplete="off"
          inputMode="decimal"
          data-testid="address-input"
        />
        <RowButton primary={address.trim() !== ""} aria-disabled={isOff || undefined} aria-busy={busy || undefined} onClick={() => void ask()} data-testid="address-ask">
          <StateSwap fit state={busy ? "busy" : "idle"} faces={{ idle: t("setup:address.ask"), busy: t("setup:searching") }} />
        </RowButton>
        <InfoTip label={t("common:hintFor", { label: t("setup:address.label") })}>{t("setup:address.hint")}</InfoTip>
      </div>
      <p id={saysId} className={styles.addressSays} role="status" data-testid="address-says">
        {says}
      </p>
      {children}
    </>
  );
}
