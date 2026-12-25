import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { LIGHT_BRAND, type FoundLight, type LightId, type LightRow } from "@/shared/contracts/lights";
import { useHeldValue } from "@/shared/lib/useHeldFlag";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowButton, RowNote, SettingRow } from "@/shared/ui/SettingRow/SettingRow";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";

import { isUsbFound, shortPortName } from "../model/deviceRail";
import { wledAddressError } from "../model/wledStatus";
import { ADDRESS_ROW, type LightAdding } from "../state/useLightAdding";
import { LightWhyNote } from "./StripNotes";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";

/** A light with the name the rail gives it. */
export interface NamedLight {
  light: LightRow;
  name: string;
}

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

/** What is asked of the one light whose device is not there, by what it lacks. */
function questionOf({ brand }: LightRow): { question: TranslationKey; yes: TranslationKey } {
  if (brand === null) return { question: "device:strip.add.same.noController", yes: "device:strip.flash.yes" };
  return {
    question: brand === LIGHT_BRAND.WLED ? "device:strip.add.same.wled" : "device:strip.add.same.usb",
    yes: "device:strip.add.same.yes",
  };
}

interface FoundLightRowProps {
  found: FoundLight;
  adding: LightAdding;
  /** The row's name, on a page that is headed by the device's. */
  label?: string;
  primary: boolean;
  /** The light it is given to; without one it becomes a light of its own. */
  into?: LightId;
  /** The one light whose device is missing: the row asks whether this is it. */
  maybe?: NamedLight | null;
}

/** A device that is there and no light yet: Add makes it one, or it is the missing one of a light that is. */
export function FoundLightRow({ found, adding, label, primary, into, maybe = null }: FoundLightRowProps) {
  const { t } = useTranslation();
  const { foundId, deviceName, address, deviceZones } = found;
  const usb = isUsbFound(found);
  const where = usb ? shortPortName(address) : address;
  const name = deviceName || (usb ? where : "WLED");
  const [pressed, setPressed] = useState<"new" | "same">("new");
  const busy = adding.busy === foundId;
  const blocked = adding.busy !== null && !busy;
  const problem = useHeldValue(adding.problems[foundId] ?? null, busy);
  const asked = into === undefined && maybe !== null ? { ...maybe, ...questionOf(maybe.light) } : null;

  const add = () => {
    setPressed("new");
    void (into === undefined ? adding.add(foundId) : adding.move(into, foundId));
  };
  const same = () => {
    if (asked === null) return;
    setPressed("same");
    void adding.move(asked.light.id, foundId);
  };
  const facts = usb ? where : t("device:strip.add.foundWled", { ip: address, count: deviceZones ?? 0 });

  return (
    <SettingRow
      label={label ?? name}
      value={facts}
      testId={usb ? "found-port" : "found-wled"}
      control={
        asked === null ? (
          <AddButton
            busy={busy}
            primary={primary}
            disabled={blocked}
            label={into === undefined ? t("device:strip.add.addNamed", { name }) : undefined}
            connects={into !== undefined}
            onClick={add}
            testId={usb ? "found-port-add" : "found-wled-add"}
          />
        ) : (
          <>
            <RowButton disabled={adding.busy !== null} aria-busy={(busy && pressed === "new") || undefined} onClick={add} data-testid="found-new">
              <StateSwap
                fit
                state={busy && pressed === "new" ? "busy" : "idle"}
                faces={{ idle: t("device:strip.add.same.no"), busy: t("device:strip.action.adding") }}
              />
            </RowButton>
            <RowButton
              primary={primary}
              disabled={adding.busy !== null}
              aria-busy={(busy && pressed === "same") || undefined}
              onClick={same}
              data-testid="found-same"
            >
              <StateSwap
                fit
                state={busy && pressed === "same" ? "busy" : "idle"}
                faces={{ idle: t(asked.yes), busy: t("device:strip.state.connecting") }}
              />
            </RowButton>
          </>
        )
      }
    >
      <Reveal open={asked !== null}>
        {asked === null ? null : (
          <RowNote tone="status" testId="found-question">
            {t(asked.question, { name: asked.name })}
          </RowNote>
        )}
      </Reveal>
      <Reveal open={problem !== null}>
        {problem ? <LightWhyNote why={problem.message} code={problem.code} testId="found-failed" /> : null}
      </Reveal>
    </SettingRow>
  );
}

interface WledAddressRowProps {
  adding: LightAdding;
  primary: boolean;
  /** The light the device is for; without one it becomes a light of its own. */
  into?: LightId;
  /** The address is the light's new one, not another device's. */
  moves?: boolean;
  /** Something else is at work on the light. */
  blocked?: boolean;
}

/** A WLED device by the address WLED shows: Add asks it what it is and makes it a light. */
export function WledAddressRow({ adding, primary, into, moves = false, blocked = false }: WledAddressRowProps) {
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
    const outcome = await adding.addAt(address.trim(), into ?? null);
    // What was found has a row of its own now, which asks what it is.
    if (outcome !== null && outcome.kind !== "problem") setAddress("");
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
          <AddButton
            busy={busy}
            primary={primary && address.trim() !== ""}
            disabled={held || address.trim() === ""}
            connects={into !== undefined}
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
      <Reveal open={problem !== null}>
        {problem ? <LightWhyNote why={problem.message} code={problem.code} testId="wled-address-failed" /> : null}
      </Reveal>
    </SettingRow>
  );
}
