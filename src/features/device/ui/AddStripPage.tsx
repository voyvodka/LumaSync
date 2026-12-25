import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { useLightSearch } from "@/features/lights/state/useLightSearch";
import { LIGHT_SEARCH_STATE, type FoundLight, type LightId, type LightSearchState } from "@/shared/contracts/lights";
import { cx } from "@/shared/lib/cx";
import { useHeldFlag } from "@/shared/lib/useHeldFlag";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RevealList } from "@/shared/ui/Reveal/RevealList";
import { RowButton, RowNote, SettingRow } from "@/shared/ui/SettingRow/SettingRow";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";

import { isUsbFound, shortPortName } from "../model/deviceRail";
import type { LightAdding } from "../state/useLightAdding";
import type { DevicePort } from "../types";
import { FoundLightRow, WledAddressRow, type NamedLight } from "./AddStripRows";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";
import styles from "./StripPage.module.css";

interface AddStripPageProps {
  isActive: boolean;
  /** "Add a strip", or the name of the strip that is given a device. */
  title: string;
  /** Everything there is to make a light of, the ones that are one already among it. */
  found: readonly FoundLight[];
  /** Serial ports that are not on the supported list: named, never offered. */
  otherPorts: readonly DevicePort[];
  adding: LightAdding;
  /** The strip that is given the device; without one, what is found becomes a light of its own. */
  into?: LightId;
  /** The strip a found device may be the missing one of. */
  lightNamed: (id: LightId | null) => NamedLight | null;
  /** Back to the page of a strip that has a device: this one is open to change it. */
  onCancel?: () => void;
}

const SEARCH_COPY: Record<LightSearchState, TranslationKey> = {
  // Until the first search has started, too: the row opens on "Searching…", not on an empty value.
  [LIGHT_SEARCH_STATE.IDLE]: "device:strip.add.searching",
  [LIGHT_SEARCH_STATE.SEARCHING]: "device:strip.add.searching",
  [LIGHT_SEARCH_STATE.LISTENING]: "device:strip.add.noneFound",
  [LIGHT_SEARCH_STATE.UNSUPPORTED]: "device:strip.add.noSearch",
  [LIGHT_SEARCH_STATE.FAILED]: "device:strip.add.searchFailed",
};

/**
 * Adding a strip, or giving one another device: a controller plugged in, listed as it appears, a WLED device
 * found on the network, or one by address.
 */
export function AddStripPage({ isActive, title, found, otherPorts, adding, into, lightNamed, onCancel }: AddStripPageProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const search = useLightSearch(isActive);
  const free = found.filter(({ lightId }) => lightId === null);
  const usb = free.filter(isUsbFound);
  const network = free.filter((each) => !isUsbFound(each));
  const searching = useHeldFlag(search.state === LIGHT_SEARCH_STATE.SEARCHING || search.state === LIGHT_SEARCH_STATE.IDLE);
  // Asked for by hand: the button then stays under the keyboard's focus while it searches.
  const [askedAgain, setAskedAgain] = useState(false);
  const failed = search.state === LIGHT_SEARCH_STATE.FAILED;
  const searchAgain = () => {
    if (searching) return;
    setAskedAgain(true);
    search.again();
  };
  const knowsOthers = search.state === LIGHT_SEARCH_STATE.LISTENING && found.some((each) => !isUsbFound(each));
  const foundRow = (each: FoundLight, only: boolean): ReactNode => (
    <FoundLightRow found={each} adding={adding} primary={only} into={into} maybe={lightNamed(each.maybeLightId)} />
  );
  return (
    <section className={pageStyles.page} hidden={!isActive} aria-labelledby={headingId} data-testid="add-strip-page">
      <h1 id={headingId} className={cx(pageStyles.title, styles.heading)}>
        {title}
      </h1>
      {onCancel ? (
        <div className={styles.changing} data-testid="add-strip-changing">
          <RowNote tone="status">{t("device:strip.add.changing")}</RowNote>
          <RowButton onClick={onCancel} data-testid="add-strip-cancel">
            {t("device:strip.firmware.cancel")}
          </RowButton>
        </div>
      ) : null}
      <div className={pageStyles.rows}>
        <Reveal open={usb.length === 0}>
          <SettingRow label={t("device:strip.add.usb")} value={t("device:strip.add.usbNone")} testId="add-strip-usb" />
        </Reveal>
        <RevealList items={usb} keyOf={({ foundId }) => foundId}>
          {(each) => foundRow(each, usb.length === 1)}
        </RevealList>
        <Reveal open={network.length === 0}>
          <SettingRow
            label={t("device:strip.add.network")}
            value={t(searching ? "device:strip.add.searching" : knowsOthers ? "device:strip.add.noneOther" : SEARCH_COPY[search.state])}
            testId="wled-browse"
            control={
              failed || askedAgain ? (
                <RowButton onClick={searchAgain} aria-disabled={searching || undefined} data-testid="wled-browse-again">
                  {t("device:strip.add.searchAgain")}
                </RowButton>
              ) : null
            }
          >
            <Reveal open={!searching}>
              {searching ? null : <RowNote tone="status">{t("device:strip.add.typeAddress")}</RowNote>}
            </Reveal>
          </SettingRow>
        </Reveal>
        <RevealList items={network} keyOf={({ foundId }) => foundId}>
          {(each) => foundRow(each, usb.length === 0 && network.length === 1)}
        </RevealList>
        <Reveal open>
          <WledAddressRow adding={adding} into={into} primary={usb.length === 0 && network.length === 0} />
        </Reveal>
        <Reveal open={otherPorts.length > 0}>
          <OtherPortsRow ports={otherPorts} />
        </Reveal>
      </div>
    </section>
  );
}

interface FoundPortPageProps {
  isActive: boolean;
  found: FoundLight;
  adding: LightAdding;
  lightNamed: (id: LightId | null) => NamedLight | null;
}

/** A controller plugged in and not added: Add is the one thing to do. */
export function FoundPortPage({ isActive, found, adding, lightNamed }: FoundPortPageProps) {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <section className={pageStyles.page} hidden={!isActive} aria-labelledby={headingId} data-testid="found-port-page">
      <h1 id={headingId} className={pageStyles.title}>
        {found.deviceName ?? shortPortName(found.address)}
      </h1>
      <div className={pageStyles.rows}>
        <Reveal open>
          <FoundLightRow
            found={found}
            adding={adding}
            label={t("device:strip.row.controller")}
            primary
            maybe={lightNamed(found.maybeLightId)}
          />
        </Reveal>
      </div>
    </section>
  );
}

/** Ports LumaSync will not open, folded: they explain an empty list without inviting a click. */
function OtherPortsRow({ ports }: { ports: readonly DevicePort[] }) {
  const { t } = useTranslation();
  const listId = useId();
  const [open, setOpen] = useState(false);
  return (
    <SettingRow
      label={t("device:strip.add.otherPorts")}
      hint={t("device:strip.add.otherPortsHint")}
      value={String(ports.length)}
      testId="add-strip-other-ports"
      control={
        <RowButton aria-expanded={open} aria-controls={listId} onClick={() => setOpen((shown) => !shown)}>
          <StateSwap
            fit
            state={open ? "hide" : "show"}
            faces={{ show: t("device:strip.add.show"), hide: t("device:strip.add.hide") }}
          />
        </RowButton>
      }
    >
      <Reveal open={open}>
        <ul id={listId} className={styles.portList}>
          {ports.map((port) => (
            <li key={port.portName}>
              {port.product ?? shortPortName(port.portName)}
              {port.product ? <span className={styles.detail}> · {shortPortName(port.portName)}</span> : null}
            </li>
          ))}
        </ul>
      </Reveal>
    </SettingRow>
  );
}
