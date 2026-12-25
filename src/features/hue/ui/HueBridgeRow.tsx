import { useId, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { useHeldFlag } from "@/shared/lib/useHeldFlag";
import { DeviceStateRow } from "@/shared/ui/DeviceStateRow/DeviceStateRow";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowButton, RowNote } from "@/shared/ui/SettingRow/SettingRow";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";

import type { HueActionId, HueActionSpec, HueNote, HueTone } from "./hueStateView";

type ResolvedAction = HueActionSpec & { id: HueActionId | string };

interface HueBridgeRowProps {
  /** Which state it shows: a new one passes the word and its actions over, the same one updates them. */
  stateKey: string;
  /** The address, beside "Bridge"; none before a bridge is known. */
  address?: string;
  word: string;
  tone: HueTone;
  note: HueNote | null;
  primary: ResolvedAction | null;
  secondary: readonly ResolvedAction[];
  more: readonly ResolvedAction[];
  /** Names the "…" button. */
  moreLabel: string;
  /** A result that belongs to the bridge, under its note. */
  children?: ReactNode;
}

/** The bridge: where it is, the state it is in, and the one thing to do about it. */
export function HueBridgeRow({
  stateKey,
  address,
  word,
  tone,
  note,
  primary,
  secondary,
  more,
  moreLabel,
  children,
}: HueBridgeRowProps) {
  const { t } = useTranslation();
  const reasonId = useId();
  const reason = primary?.disabled && primary.reason ? { id: reasonId, text: primary.reason } : null;
  return (
    <DeviceStateRow
      label={t("hue:row.bridge")}
      value={address}
      testId="hue-bridge-row"
      stateKey={stateKey}
      word={word}
      tone={tone}
      stateTestId="hue-state"
      actions={
        <>
          {secondary.map((action) => (
            <HueActionButton key={action.id} action={action} />
          ))}
          {primary ? <HueActionButton action={primary} primary describedBy={reason?.id} /> : null}
        </>
      }
      menu={{
        label: moreLabel,
        testId: "hue-more",
        items: more.map((action) => ({
          id: action.id,
          label: action.label,
          onSelect: action.onClick,
          danger: action.danger,
          confirm: action.confirm,
          disabled: action.disabled || action.busy,
        })),
      }}
      reason={reason}
    >
      <Reveal open={note !== null}>{note ? <HueNoteLine note={note} /> : null}</Reveal>
      {children}
    </DeviceStateRow>
  );
}

/** A row action. With a busy label it keeps the wider label's width, so nothing beside it moves. */
export function HueActionButton({
  action,
  primary = false,
  describedBy,
  className,
  ref,
}: {
  action: ResolvedAction;
  primary?: boolean;
  describedBy?: string;
  className?: string;
  ref?: Ref<HTMLButtonElement>;
}) {
  // Held: a check that answers in a few ms flashed its busy label and back.
  const busy = useHeldFlag(action.busy ?? false);
  return (
    <RowButton
      ref={ref}
      primary={primary}
      className={className}
      onClick={action.onClick}
      disabled={action.disabled || busy}
      aria-busy={busy || undefined}
      aria-describedby={describedBy}
      data-action={action.id}
    >
      {action.busyLabel ? (
        <StateSwap fit state={busy ? "busy" : "idle"} faces={{ idle: action.label, busy: action.busyLabel }} />
      ) : (
        action.label
      )}
    </RowButton>
  );
}

/** What happened and what to do, in a line; the raw code, for support, behind ⓘ. */
export function HueNoteLine({ note, error = false }: { note: HueNote; error?: boolean }) {
  const { t } = useTranslation();
  return (
    <RowNote tone={error ? "error" : "status"} testId={note.testId}>
      {note.lines.join(" ")}
      {note.code ? (
        <>
          {" "}
          <InfoTip label={t("hue:page.codeTip")}>
            <span data-testid="hue-fault-code">
              {t("hue:card.codeLabel")} <code>{note.code}</code>
            </span>
          </InfoTip>
        </>
      ) : null}
    </RowNote>
  );
}
