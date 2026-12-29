import { type ReactNode, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { HueIdentifyStatus } from "@/shared/contracts/hue";
import type { HueAreaLight, HueAreaReadResult } from "@/shared/contracts/hueAreas";
import { isGuess, lightGroups, placeOf, type AreaDraft } from "@/features/hue/model/hueAreaDraft";
import type { HueAreaEditor } from "@/features/hue/state/useHueAreaEditor";
import { HueLampLook, useRoomLamps } from "@/features/looks/ui/HueLampLook";
import { lampFamily } from "@/features/room-view/model/lampFamily";
import { ConfirmPopover } from "@/shared/ui/ConfirmPopover/ConfirmPopover";
import { IconChevronDown } from "@/shared/ui/icons";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { SettingRow } from "@/shared/ui/SettingRow/SettingRow";
import { ValueBox } from "@/shared/ui/ValueBox/ValueBox";

import styles from "./HueArea.module.css";
import { HueActionButton } from "./HueBridgeRow";
import { HueSpotPicker } from "./HueSpotPicker";

/** What a bridge takes in one area (`TICKED_AT_FIRST` in `commands/hue/areas/assumptions.rs`). Said, not
 *  enforced: the bridge has the last word. */
export const USUAL_LIGHT_LIMIT = 10;

interface HueAreaLightsProps {
  editor: HueAreaEditor;
  /** The area is being read or its places written: nothing in it is changed or sent. */
  isHeld: boolean;
  onIdentify: (lightIds: string[]) => Promise<HueIdentifyStatus>;
  /** Under the lights, once they are read. */
  children?: ReactNode;
}

/** The lights that can be in the open area: a tick for each that is, and where it stands. */
export function HueAreaLights({ editor, isHeld, onIdentify, children }: HueAreaLightsProps) {
  const { t } = useTranslation();
  const { open } = editor;
  const removeRef = useRef<HTMLButtonElement | null>(null);
  const read = open?.read ?? null;
  const draft = open?.draft ?? null;
  const area = read?.area ?? null;

  return (
    <>
      <SettingRow
        label={t("hue:areaEdit.lights")}
        testId="hue-area-lights"
        value={
          draft === null
            ? editor.message === null
              ? t("hue:areaEdit.reading")
              : undefined
            : read?.lights.length === 0
              ? undefined
              : t("hue:areaEdit.count", { count: draft.ticked.size, max: USUAL_LIGHT_LIMIT })
        }
      />
      {read && draft ? <Lights key={area?.id ?? "new"} read={read} draft={draft} editor={editor} isHeld={isHeld} onIdentify={onIdentify} /> : null}
      {read && draft ? children : null}
      {area ? (
        <div className={styles.foot}>
          <HueActionButton
            ref={removeRef}
            className={styles.remove}
            action={{
              id: "deleteArea",
              label: t("hue:areaEdit.remove"),
              busyLabel: t("hue:areaEdit.removing"),
              busy: editor.busy === "delete",
              disabled: editor.busy !== null || isHeld,
              onClick: editor.askToDelete,
            }}
          />
          <ConfirmPopover
            open={editor.asking === "delete" && !isHeld}
            anchorRef={removeRef}
            label={t("hue:areaEdit.remove")}
            title={t("hue:areaEdit.askDelete.title", { name: area.name })}
            text={[
              ...(editor.isLit ? [t("hue:areaEdit.askDelete.lit")] : []),
              ...(area.mayChange ? [] : [t("hue:areaEdit.askDelete.foreign")]),
              t("hue:areaEdit.askDelete.body"),
            ].join(" ")}
            confirmLabel={t("hue:areaEdit.askDelete.confirm")}
            cancelLabel={t("hue:page.cancel")}
            danger
            onConfirm={() => editor.answer(true)}
            onCancel={() => editor.answer(false)}
            testId="hue-area-delete"
            confirmTestId="hue-area-delete-yes"
          />
        </div>
      ) : null}
    </>
  );
}

interface LightsProps extends Omit<HueAreaLightsProps, "children"> {
  read: HueAreaReadResult;
  draft: AreaDraft;
}

function Lights({ read, draft, editor, isHeld, onIdentify }: LightsProps) {
  const { t } = useTranslation();
  const lamps = useRoomLamps();
  const [showsFar, setShowsFar] = useState(false);
  const { near, far } = useMemo(() => lightGroups(read), [read]);
  const [placing, setPlacing] = useState<string | null>(null);
  // Kept while the picker closes, so it settles out with its own light.
  const [placed, setPlaced] = useState<HueAreaLight | null>(null);
  const placeRef = useRef<HTMLButtonElement | null>(null);
  const nameOf = (light: HueAreaLight) => light.name ?? t("hue:areaEdit.unnamed");
  const isBusy = editor.busy !== null || isHeld;

  const row = (light: HueAreaLight, isFar = false) => {
    const { serviceId } = light;
    const isIn = draft.ticked.has(serviceId);
    const place = placeOf(light, draft);
    const placeText = t(place === "asInRoom" ? "hue:areaEdit.asInRoom" : `hue:areaEdit.spots.${place}`);
    return (
      <li key={serviceId} className={styles.light} data-in={isIn || undefined}>
        <HueLampLook service={serviceId} said={lampFamily(light.archetype, light.points.length)} areaId={read.area?.id ?? null} channelIds={(read.area?.channels ?? []).flatMap(({ lightKey, channelId }) => (lightKey?.startsWith(`${serviceId}:`) ? channelId : []))} name={nameOf(light)} lamps={lamps} />
        <label className={styles.pick}>
          <input
            type="checkbox"
            checked={isIn}
            // One the bridge lets out of the area only: ticked off and saved, it could not come back.
            disabled={isBusy || (!light.canJoin && !light.inArea)}
            onChange={(event) => editor.tick(serviceId, event.target.checked)}
          />
          <span className={styles.lightName} title={nameOf(light)}>
            {nameOf(light)}
          </span>
          {isFar && light.roomName ? <span className={styles.aside}>{light.roomName}</span> : null}
        </label>
        {isIn ? (
          <>
            {isGuess(light, draft) ? <span className={styles.aside}>{t("hue:areaEdit.guess")}</span> : null}
            <ValueBox
              open={placing === serviceId}
              className={styles.place}
              disabled={isBusy}
              aria-haspopup="dialog"
              aria-label={t("hue:areaEdit.place", { name: nameOf(light), place: placeText })}
              onClick={(event) => {
                placeRef.current = event.currentTarget;
                setPlaced(light);
                setPlacing(placing === serviceId ? null : serviceId);
              }}
            >
              {placeText}
            </ValueBox>
          </>
        ) : null}
      </li>
    );
  };

  if (read.lights.length === 0) return <p className={styles.aside}>{t("hue:areaEdit.noLights")}</p>;
  const others = read.lights.filter(({ serviceId }) => draft.ticked.has(serviceId) && serviceId !== placed?.serviceId);
  // Of one that stands as in the room, a light of the area has the bridge's spot here, which it left.
  const taken = others.flatMap((light) => (light.inArea && placeOf(light, draft) === "asInRoom" ? [] : [draft.spots.get(light.serviceId) ?? light.spot]));
  return (
    <>
      <ul className={styles.lights}>
        {near.map((light) => row(light))}
        {far.length > 0 ? (
          <li className={styles.light} key="far">
            <button type="button" className={styles.fold} aria-expanded={showsFar} onClick={() => setShowsFar(!showsFar)} data-testid="hue-area-far">
              {t("hue:areaEdit.otherRooms", { count: far.length })}
              <IconChevronDown />
            </button>
          </li>
        ) : null}
      </ul>
      <Reveal open={showsFar}>
        <ul className={styles.lights}>{far.map((light) => row(light, true))}</ul>
      </Reveal>
      <HueSpotPicker
        light={placed}
        name={placed ? nameOf(placed) : ""}
        open={placing !== null}
        onClose={() => setPlacing(null)}
        anchorRef={placeRef}
        spot={placed ? (draft.spots.get(placed.serviceId) ?? placed.spot) : "middle"}
        isThere={placed !== null && placeOf(placed, draft) !== "asInRoom"}
        taken={new Set(taken)}
        onPick={(spot) => {
          setPlacing(null);
          placeRef.current?.focus();
          if (placed && !isBusy) editor.place(placed.serviceId, spot);
        }}
        onIdentify={onIdentify}
      />
    </>
  );
}
