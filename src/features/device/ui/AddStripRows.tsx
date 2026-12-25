import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { WledDeviceInfo } from "@/shared/contracts/device";
import { useHeldFlag, useHeldValue } from "@/shared/lib/useHeldFlag";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowButton, RowNote, SettingRow } from "@/shared/ui/SettingRow/SettingRow";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";

import { shortPortName } from "../model/deviceRail";
import { wledAddressError } from "../model/wledStatus";
import { connectAsUser } from "../state/connectAsUser";
import { useWledAdd } from "../state/useWledAdd";
import type { WledConnectDeps } from "../state/useWledConnect";
import type { DevicePort } from "../types";
import type { UseDeviceConnectionResult } from "../useDeviceConnection";
import { CodedNote, WledCodedNote, connectFailedOn } from "./StripNotes";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";

/** What was just added, so the page it became can open and ask whether it lit. */
export type AddedOutput = { kind: "serial"; portName: string } | { kind: "wled"; ip: string };

/** The Add button: its busy label keeps the wider label's width, so nothing beside it moves. */
function AddButton({
  busy,
  primary,
  disabled,
  label,
  connects = false,
  onClick,
  testId,
}: {
  busy: boolean;
  primary: boolean;
  disabled?: boolean;
  label?: string;
  /** The strip is there already: it is connected, not added. */
  connects?: boolean;
  onClick: () => void;
  testId: string;
}) {
  const { t } = useTranslation();
  return (
    <RowButton
      primary={primary}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      aria-label={label}
      onClick={onClick}
      data-testid={testId}
    >
      <StateSwap
        fit
        state={busy ? "busy" : "idle"}
        faces={
          connects
            ? { idle: t("device:strip.action.connect"), busy: t("device:strip.state.connecting") }
            : { idle: t("device:strip.action.add"), busy: t("device:strip.action.adding") }
        }
      />
    </RowButton>
  );
}

interface FoundPortRowProps {
  port: DevicePort;
  device: UseDeviceConnectionResult;
  /** The row's name; the port's product when omitted. */
  label?: string;
  primary: boolean;
  /** Under the row, before any failure: what adding it changes. */
  note?: ReactNode;
  /** Another add on the page is running: two at once would race for the one driven strip. */
  blocked?: boolean;
  onAdded: (added: AddedOutput) => void;
}

/** A supported controller plugged in and not a strip yet: Add connects it. */
export function FoundPortRow({ port, device, label, primary, note, blocked = false, onAdded }: FoundPortRowProps) {
  const { t } = useTranslation();
  const name = port.product ?? shortPortName(port.portName);
  const adding = useHeldFlag(device.isConnecting && device.selectedPort === port.portName);
  const failure = useHeldValue(connectFailedOn(device, port.portName) ? device.statusCard : null, adding);

  const add = async () => {
    if (await connectAsUser(device, port.portName)) onAdded({ kind: "serial", portName: port.portName });
  };

  return (
    <SettingRow
      label={label ?? name}
      value={label === undefined ? shortPortName(port.portName) : `${name} · ${shortPortName(port.portName)}`}
      testId="found-port"
      control={
        <AddButton
          busy={adding}
          primary={primary}
          disabled={blocked || (device.isConnecting && !adding)}
          label={t("device:strip.add.addNamed", { name })}
          onClick={() => void add()}
          testId="found-port-add"
        />
      }
    >
      <Reveal open={note !== undefined && note !== null}>{note}</Reveal>
      <Reveal open={failure !== null}>
        {failure ? <CodedNote failure={failure} testId="strip-connect-error" /> : null}
      </Reveal>
    </SettingRow>
  );
}

interface FoundWledRowProps {
  found: WledDeviceInfo;
  onBound: (device: WledDeviceInfo) => Promise<void>;
  onAdded: (added: AddedOutput) => void;
  primary: boolean;
  /** Another add on the page is running: two at once would race for the one driven strip. */
  blocked?: boolean;
  onBusyChange?: (busy: boolean) => void;
  deps?: WledConnectDeps;
}

/** A WLED device the browse found: Add asks it again what it is and binds it. */
export function FoundWledRow({ found, onBound, onAdded, primary, blocked = false, onBusyChange, deps }: FoundWledRowProps) {
  const { t } = useTranslation();
  const { adding, failure, add } = useWledAdd({
    onBound,
    onAdded: (ip) => onAdded({ kind: "wled", ip }),
    onBusyChange,
    deps,
  });
  const name = found.name || "WLED";

  return (
    <SettingRow
      label={name}
      value={t("device:strip.add.foundWled", { ip: found.ip, count: found.ledCount })}
      testId="found-wled"
      control={
        <AddButton
          busy={adding}
          primary={primary}
          disabled={blocked}
          label={t("device:strip.add.addNamed", { name })}
          onClick={() => void add(found.ip)}
          testId="found-wled-add"
        />
      }
    >
      <Reveal open={failure !== null}>
        {failure ? <WledCodedNote status={failure} testId="found-wled-failed" /> : null}
      </Reveal>
    </SettingRow>
  );
}

interface WledAddressRowProps {
  /** Records a bound device: the saved strip, and the switch away from the other outputs. */
  onBound: (device: WledDeviceInfo) => Promise<void>;
  onAdded?: (added: AddedOutput) => void;
  primary: boolean;
  /** Another add on the page is running: two at once would race for the one driven strip. */
  blocked?: boolean;
  /** Told when this row's add starts and ends, so the page can hold the others. */
  onBusyChange?: (busy: boolean) => void;
  /** The device already bound: its address opens its strip instead of binding it a second time. */
  boundIp?: string | null;
  /** The address is a saved strip's new one, not a new strip's. */
  moves?: boolean;
  deps?: WledConnectDeps;
}

/** A WLED device by the address WLED shows: Add asks it what it is and binds it. */
export function WledAddressRow({
  onBound,
  onAdded,
  primary,
  blocked = false,
  onBusyChange,
  boundIp = null,
  moves = false,
  deps,
}: WledAddressRowProps) {
  const { t } = useTranslation();
  const errorId = useId();
  const [address, setAddress] = useState("");
  const [invalid, setInvalid] = useState<ReturnType<typeof wledAddressError>>(null);
  const { adding, failure, add, clearFailure } = useWledAdd({
    onBound,
    onAdded: (ip) => onAdded?.({ kind: "wled", ip }),
    onBusyChange,
    deps,
  });

  const submit = async () => {
    const error = wledAddressError(address);
    setInvalid(error);
    if (error) {
      clearFailure();
      return;
    }
    const ip = address.trim();
    if (ip === boundIp) {
      clearFailure();
      onAdded?.({ kind: "wled", ip });
      return;
    }
    await add(ip);
  };

  return (
    <SettingRow
      label={t(moves ? "device:strip.add.newAddress" : "device:strip.add.wled")}
      hint={t(moves ? "device:strip.add.newAddressHint" : "device:strip.add.wledHint")}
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
              if (event.key === "Enter" && !adding && !blocked) {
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
          <AddButton
            busy={adding}
            primary={primary && address.trim() !== ""}
            disabled={blocked || address.trim() === ""}
            connects={moves}
            onClick={() => void submit()}
            testId="wled-address-add"
          />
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
      <Reveal open={failure !== null}>
        {failure ? <WledCodedNote status={failure} testId="wled-address-failed" /> : null}
      </Reveal>
    </SettingRow>
  );
}
