import type { TFunction } from "i18next";
import { useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";

import { HUE_AREA_NAME_MAX, HUE_AREA_STREAMER, HUE_AREA_UNDO_OF } from "@/shared/contracts/hueAreas";
import { missingIn } from "@/features/hue/model/hueAreaDraft";
import type { HueAreaMessage, HueAreaWayOut } from "@/features/hue/model/hueAreaMessage";
import type { HueAreaEditor } from "@/features/hue/state/useHueAreaEditor";
import type { UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";
import { LIGHT_VIEW } from "@/features/lights/model/lightState";
import { ConfirmPopover } from "@/shared/ui/ConfirmPopover/ConfirmPopover";
import { IconPlus } from "@/shared/ui/icons";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import { PickerList } from "@/shared/ui/PickerList/PickerList";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowButton, RowNote, SettingRow } from "@/shared/ui/SettingRow/SettingRow";
import { ValueBox } from "@/shared/ui/ValueBox/ValueBox";

import styles from "./HueArea.module.css";
import { USUAL_LIGHT_LIMIT } from "./HueAreaLights";
import { HueActionButton } from "./HueBridgeRow";
import pageStyles from "./HuePage.module.css";
import type { HueActionSpec } from "./hueStateView";
import type { HueAreaChoice } from "./useHueAreaChoice";

interface HueAreaRowProps {
  hue: UseHueOnboardingResult;
  editor: HueAreaEditor;
  choice: HueAreaChoice;
  /** `null` when the state only shows the area. */
  change: HueActionSpec | null;
  /** The page's amber action is choosing an area. */
  primary: boolean;
  onStopHue: () => void;
}

/** The entertainment area: the one in use with a list to choose another from, or the one being made or
 *  changed, in the same place. What came of the last press stands under it. */
export function HueAreaRow({ hue, editor, choice, change, primary, onStopHue }: HueAreaRowProps) {
  const { t } = useTranslation();
  const isEditing = editor.open !== null;

  // The buttons change places with the field, a pressed one lets go of the focus while it works, and an undo
  // is gone once it is done: the focus goes to what took their place.
  const rowRef = useRef<HTMLDivElement | null>(null);
  const { open, busy } = editor;
  const shows = open === null ? "box" : open.isFirst ? "first" : (open.areaId ?? "new");
  const before = useRef({ shows, busy });
  const handedTo = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = { shows, busy };
    const isAsked = shows !== "box" && shows !== "first";
    const hasOpened = isAsked && was.shows !== shows;
    // The last area gone, the box is followed by the form for a new one.
    const isGone = handedTo.current !== null && !handedTo.current.isConnected;
    const hasEnded = isGone || (was.busy !== null && busy === null) || (!isAsked && was.shows !== "box" && was.shows !== "first");
    if (!hasOpened && !(hasEnded && document.activeElement === document.body)) return;
    // With no area left to choose, the way back is what there is.
    const next = ["[data-area-name]", "[data-action='changeArea']", "[data-testid='hue-area-take-back']"];
    handedTo.current = next.map((selector) => rowRef.current?.querySelector<HTMLElement>(selector) ?? null).find((found) => found !== null) ?? null;
    handedTo.current?.focus();
  }, [shows, busy]);

  return (
    <div ref={rowRef}>
      <SettingRow
        label={t("hue:row.area")}
        hint={t("hue:areas.hint")}
        value={isEditing || change !== null ? undefined : areaText(hue, t)}
        testId="hue-area-row"
        controlFills={isEditing}
        control={isEditing ? <EditedArea editor={editor} /> : change === null ? null : <ChosenArea hue={hue} editor={editor} choice={choice} change={change} primary={primary} />}
      >
        <AreaLines hue={hue} editor={editor} onSwitch={choice.pick} onStopHue={onStopHue} />
      </SettingRow>
    </div>
  );
}

function areaText({ selectedArea, selectedAreaId }: UseHueOnboardingResult, t: TFunction): string {
  if (selectedArea) return `${selectedArea.name} · ${t("hue:areas.lights", { count: selectedArea.lightCount })}`;
  // Chosen, and its name not read yet: "None chosen" would be wrong.
  return selectedAreaId === null ? t("hue:page.noArea") : "";
}

function ChosenArea({ hue, editor, choice, change, primary }: { change: HueActionSpec } & Pick<HueAreaRowProps, "hue" | "editor" | "choice" | "primary">) {
  const { t } = useTranslation();
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const listId = useId();
  const areas = hue.areaGroups.flatMap((group) => group.areas);
  const text = areaText(hue, t);
  const { selectedArea } = hue;

  return (
    <>
      <ValueBox
        ref={anchorRef}
        open={choice.open}
        primary={primary}
        className={styles.box}
        onClick={change.onClick}
        disabled={change.disabled}
        aria-controls={choice.open ? listId : undefined}
        aria-label={t("hue:page.changeArea", { value: text })}
        data-action="changeArea"
      >
        <span className={styles.boxText}>{text || t("hue:row.area")}</span>
      </ValueBox>
      <PickerList
        open={choice.open}
        onClose={choice.close}
        anchorRef={anchorRef}
        side="below"
        id={listId}
        label={t("hue:areas.selectLabel")}
        width="fit"
        items={areas}
        itemKey={(item) => item.id}
        selectedIndex={areas.findIndex((item) => item.id === hue.selectedAreaId)}
        // Held by another app: listed, so the choice is understood, but not pickable.
        isDisabled={(item) => Boolean(item.activeStreamer) && item.id !== hue.selectedAreaId}
        renderItem={(item) => (
          <>
            <span className={styles.optionName}>{item.name}</span>
            <span className={pageStyles.optionMeta}>
              {item.activeStreamer ? t(LIGHT_VIEW.usedElsewhere.word) : t("hue:areas.lights", { count: item.lightCount })}
            </span>
          </>
        )}
        onPick={(index) => {
          const picked = areas[index];
          if (picked) choice.pick(picked.id);
          anchorRef.current?.focus();
        }}
        last={{
          label: (
            <>
              <IconPlus />
              {t("hue:areaEdit.newArea")}
            </>
          ),
          testId: "hue-area-new",
          onPick: () => {
            choice.close();
            editor.startNew();
          },
        }}
      />
      {selectedArea ? (
        <RowButton disabled={editor.busy !== null} onClick={() => editor.edit(selectedArea.id)} data-action="editArea">
          {t("hue:areaEdit.edit")}
        </RowButton>
      ) : null}
    </>
  );
}

function EditedArea({ editor }: { editor: HueAreaEditor }) {
  const { t } = useTranslation();
  const saveRef = useRef<HTMLButtonElement | null>(null);
  const { open, busy } = editor;
  // The last one while the row changes back.
  if (open === null) return null;
  const { draft, areaId, isFirst, read } = open;
  const isNew = areaId === null;
  const canSend = draft !== null && read !== null && missingIn(draft) === null && !editor.waitsForHue && busy === null;
  const send = isNew ? editor.create : editor.save;

  return (
    <div className={styles.editLine}>
      <input
        type="text"
        className={styles.name}
        value={draft?.name ?? ""}
        // Not disabled: that would let go of the focus while the bridge is asked.
        readOnly={draft === null || busy !== null}
        aria-label={t("hue:areaEdit.name")}
        autoComplete="off"
        spellCheck={false}
        data-area-name=""
        // Counted as the bridge counts, in characters: `maxLength` cuts one like 𝄞 in half.
        onChange={(event) => editor.rename([...event.target.value].slice(0, HUE_AREA_NAME_MAX).join(""))}
        onKeyDown={(event) => {
          if (event.key === "Enter" && canSend) send();
          if (event.key === "Escape" && !isFirst && busy === null) editor.close();
        }}
      />
      {isFirst ? null : (
        <RowButton onClick={editor.close} disabled={busy !== null}>
          {t("hue:page.cancel")}
        </RowButton>
      )}
      <HueActionButton
        ref={saveRef}
        primary
        action={{
          id: isNew ? "createArea" : "saveArea",
          label: t(isNew ? "hue:areaEdit.create" : "hue:areaEdit.save"),
          busyLabel: t(isNew ? "hue:areaEdit.creating" : "hue:areaEdit.saving"),
          busy: busy === "create" || busy === "save",
          disabled: !canSend,
          onClick: send,
        }}
      />
      <ConfirmPopover
        open={editor.asking === "save"}
        anchorRef={saveRef}
        label={t("hue:areaEdit.save")}
        title={t("hue:areaEdit.ask.title")}
        text={t("hue:areaEdit.ask.body")}
        confirmLabel={t("hue:areaEdit.save")}
        cancelLabel={t("hue:page.cancel")}
        onConfirm={() => editor.answer(true)}
        onCancel={() => editor.answer(false)}
        testId="hue-area-ask"
        confirmTestId="hue-area-ask-yes"
      />
    </div>
  );
}

/** What the draft as it stands needs, before it is sent. */
function draftMessage(editor: HueAreaEditor): (Pick<HueAreaMessage, "wayOut"> & { text: HueAreaMessage["text"] }) | null {
  const { open } = editor;
  if (!open?.read || !open.draft || open.read.lights.length === 0) return null;
  if (editor.waitsForHue) return { text: "hue:areaEdit.says.lightsWhileLit", wayOut: "stopHue" };
  const missing = missingIn(open.draft);
  if (missing) return { text: missing === "name" ? "hue:areaEdit.needsName" : "hue:areaEdit.needsLight" };
  if (open.draft.ticked.size > USUAL_LIGHT_LIMIT) return { text: "hue:areaEdit.overLimit" };
  return open.read.area?.streamer === HUE_AREA_STREAMER.OTHER_APP ? { text: "hue:areaEdit.says.inUse" } : null;
}

function AreaLines({ hue, editor, onSwitch, onStopHue }: Pick<HueAreaRowProps, "hue" | "editor" | "onStopHue"> & { onSwitch: (areaId: string) => void }) {
  const { t } = useTranslation();
  const { undo, busy } = editor;
  const message: HueAreaMessage | null = editor.message ?? draftMessage(editor);
  // While one is being changed the last one's undo waits; the form the page opens by itself is no change yet.
  const showsUndo = undo !== null && (editor.open === null || editor.open.isFirst);
  const isListed = undo !== null && hue.areaGroups.some((group) => group.areas.some(({ id }) => id === undo.areaId));

  const wayOut = (way: HueAreaWayOut) => (
    <button type="button" className={styles.wayOut} onClick={way === "stopHue" ? onStopHue : editor.readAgain}>
      {t(way === "stopHue" ? "hue:actions.stop" : "hue:page.retry")}
    </button>
  );
  return (
    <>
      <Reveal open={showsUndo}>
        {undo ? (
          <RowNote tone="status" testId="hue-area-undo">
            {t(undo.isSure ? `hue:areaEdit.done.${undo.of}` : "hue:areaEdit.done.deleteUnknown", { name: undo.areaName })}
            {undo.of === HUE_AREA_UNDO_OF.CREATE && isListed && undo.areaId !== hue.selectedAreaId ? (
              <button type="button" className={styles.wayOut} disabled={busy !== null} onClick={() => onSwitch(undo.areaId)}>
                {t("hue:areaEdit.switchTo")}
              </button>
            ) : null}
            <button type="button" className={styles.wayOut} disabled={busy !== null} onClick={editor.takeBack} data-testid="hue-area-take-back">
              {t(busy === "undo" ? "hue:areaEdit.undoing" : "hue:areaEdit.undo")}
            </button>
          </RowNote>
        ) : null}
      </Reveal>
      <Reveal open={message !== null}>
        {message ? (
          <RowNote tone="status" testId="hue-area-says">
            {t(message.text, {
              name: message.name,
              max: USUAL_LIGHT_LIMIT,
              parts: message.parts?.map((part) => t(`hue:areaEdit.parts.${part}`)).join(", "),
            })}
            {message.code && !message.isGood ? (
              <>
                {" "}
                <InfoTip label={t("hue:page.codeTip")}>
                  {t("hue:card.codeLabel")} <code>{message.code}</code>
                </InfoTip>
              </>
            ) : null}
            {message.wayOut ? wayOut(message.wayOut) : null}
          </RowNote>
        ) : null}
      </Reveal>
    </>
  );
}
