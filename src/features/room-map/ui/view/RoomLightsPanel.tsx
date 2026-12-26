import { type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";
import { plainText } from "@/shared/lib/plainText";
import { useKeptFocus } from "@/shared/lib/useKeptFocus";
import { useMediaQuery } from "@/shared/lib/useMediaQuery";
import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { IconCheck } from "@/shared/ui/icons";
import { Toggle } from "@/shared/ui/Toggle/Toggle";

import { groupLights, type ListedLight, LONG_LIST } from "../../model/lightList";
import { usePaletteKeys } from "../../state/usePaletteKeys";
import { DOCK_BOTTOM_PX, DOCK_HEIGHT_PX, LIGHTS_PANEL_PX, ROOM_MAP_FIT_INSETS } from "../dock/dockGeometry";
import { IconBack, IconIdentify, IconOnScreen, IconSearch } from "../dock/dockIcons";
import { LampGlyph } from "../objects/LampGlyph";
import { AllLightsGlyph } from "./AllLightsGlyph";
import styles from "./RoomLightsPanel.module.css";
import { LightPaintControls, WHITE_LESS_PX } from "./LightPaintControls";
import { reachName } from "./reachName";
import type { LightControls, OnScreenPress } from "./useLightControls";
import type { LightPaint } from "./useLightPaint";

const NARROW = "(width < 1000px) or (height < 720px)";
const BOTTOM_PX = DOCK_BOTTOM_PX + DOCK_HEIGHT_PX + 8;
const highest = (less = 0) => `calc(100% - ${BOTTOM_PX + ROOM_MAP_FIT_INSETS.top + less}px)`;
const ALL = "all";
const headId = (group: string) => `group-${group}`;

export interface RoomLightsPanelProps {
  id: string;
  ref?: Ref<HTMLElement>;
  listed: readonly ListedLight[];
  picked: readonly ListedLight[];
  /** Nothing is picked, a light the list does not have neither. */
  isAll: boolean;
  /** What the lights glow in now; null while they are off. */
  colour: string | null;
  controlsOf: (one: ListedLight) => LightControls;
  /** Sets the lamps on the real screen, the first one picked; null where that is not to be had. */
  onScreenOfAll?: OnScreenPress | null;
  paints: LightPaint;
  /** `additive`: one more of them, or one less. */
  onPick: (id: string, additive: boolean) => void;
  onPickAll: (ids: readonly string[]) => void;
  /** What the pointer or the keys are on, for the room to ring. */
  onHint: (id: string | null) => void;
  /** Opened by a key, which goes on from the row that is picked. */
  takesFocus?: boolean;
  onClose: () => void;
}

/**
 * The room's lights in a list beside it, and under the list the colour of what is picked and what can be done with it. It is no
 * popover: a press in the room picks a light and leaves it open. In a small window the two take turns in one place.
 */
export function RoomLightsPanel({ id, ref, listed, picked, isAll, colour, controlsOf, onScreenOfAll = null, paints, onPick, onPickAll, onHint, takesFocus = false, onClose }: RoomLightsPanelProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const isNarrow = useMediaQuery(NARROW);
  const isLong = listed.length >= LONG_LIST;
  const words = isLong ? plainText(query).split(/\s+/).filter(Boolean) : [];
  const found = listed.filter(({ light }) => words.every((word) => plainText(light.name).includes(word)));
  const groups = groupLights(found, t).map((group) => ({ ...group, hasHead: isLong || group.id === "apart" }));
  const isPicked = useMemo(() => new Set(picked.map((one) => one.id)), [picked]);
  const only = picked.length === 1 ? picked[0]! : null;
  const ticks = picked.length > 1;

  const onlyId = only?.id ?? null;
  const [page, setPage] = useState<"list" | "one">("list");
  const [seen, setSeen] = useState(onlyId);
  // Picked in the room; a press in the list says itself which of the two it leads to.
  if (seen !== onlyId) {
    setSeen(onlyId);
    setPage(onlyId === null ? "list" : "one");
  }
  const leadOn = (ids: readonly string[]) => {
    setSeen(ids.length === 1 ? ids[0]! : null);
    setPage("one");
  };
  const shown = isNarrow ? page : "both";
  const tallest = highest(shown === "both" && paints.look?.now.kelvin !== undefined ? WHITE_LESS_PX : 0);

  const { tileProps } = usePaletteKeys([[ALL], ...groups.flatMap((group) => [...(group.hasHead ? [[headId(group.id)]] : []), ...group.lights.map((one) => [one.id])])]);
  const rootRef = useRef<HTMLElement | null>(null);
  const rowOf = (rowId: string) => rootRef.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(rowId)}"]`);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new pick, or the list back in its place, brings its row in sight
  useEffect(() => {
    if (onlyId !== null) rowOf(onlyId)?.scrollIntoView?.({ block: "nearest" });
  }, [onlyId, shown]);

  // A row that goes says nothing of the pointer leaving it.
  const hinted = useRef<string | null>(null);
  const hint = (rowId: string | null) => {
    hinted.current = rowId;
    onHint(rowId);
  };
  const isHintGone = hinted.current !== null && !found.some(({ id: rowId }) => rowId === hinted.current);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the page in place, or a row gone from it, is the trigger
  useEffect(() => {
    if (hinted.current !== null) hint(null);
  }, [shown, isHintGone]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: as it opens
  useEffect(() => {
    if (takesFocus) rowOf(onlyId ?? ALL)?.focus();
  }, []);

  // The page that went took the focus with it.
  const wasShown = useRef(shown);
  const byKeys = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the page in place is the trigger
  useEffect(() => {
    if (wasShown.current === shown) return;
    wasShown.current = shown;
    if (!byKeys.current) return;
    byKeys.current = false;
    if (shown === "one") rootRef.current?.querySelector<HTMLElement>("[data-back]")?.focus();
    else rowOf(onlyId ?? ALL)?.focus();
  }, [shown]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    if (query !== "" && shown !== "one") setQuery("");
    else if (paints.along?.chosen) paints.along.onChoose(null);
    else if (picked.length > 0) {
      byKeys.current = shown === "one";
      onPickAll([]);
      rowOf(ALL)?.focus();
    } else onClose();
  };

  const press = (rowId: string, event: MouseEvent<HTMLButtonElement>) => {
    const onTick = event.target instanceof Element && event.target.closest("[data-tick]") !== null;
    const adds = event.shiftKey || onTick;
    if (!adds) {
      byKeys.current = event.detail === 0;
      leadOn([rowId]);
    } else {
      // More of them may follow: the list stays.
      const next = isPicked.has(rowId) ? [...isPicked].filter((one) => one !== rowId) : [...isPicked, rowId];
      setSeen(next.length === 1 ? next[0]! : null);
    }
    onPick(rowId, adds);
  };
  const row = (one: ListedLight, tile = tileProps(one.id), own = paints.backgroundOf(one)) => (
    <button
      key={one.id}
      type="button"
      {...tile}
      onFocus={() => {
        tile.onFocus();
        hint(one.id);
      }}
      onBlur={() => hint(null)}
      onPointerEnter={() => hint(one.id)}
      onPointerLeave={() => hint(null)}
      className={styles.row}
      data-row={one.id}
      data-away={one.word !== null || undefined}
      aria-pressed={isPicked.has(one.id)}
      title={one.light.name}
      onClick={(event) => press(one.id, event)}
    >
      {ticks && (
        <span className={styles.tick} data-tick="" aria-hidden="true">
          {isPicked.has(one.id) && <IconCheck />}
        </span>
      )}
      <span className={styles.glyph} style={own?.isWhole && paints.isOn && one.word === null ? ({ "--lights-now": own.css } as CSSProperties) : undefined}>
        <LampGlyph look={one.look} />
      </span>
      <span className={styles.name}>{one.light.name}</span>
      {one.word && <span className={styles.word}>{t(one.word)}</span>}
      {own && <span className={own.isWhole ? styles.dot : styles.stretches} style={{ background: own.css }} role="img" aria-label={t("roomMap:view.list.ownColour")} />}
    </button>
  );

  return (
    <aside
      ref={(element) => {
        rootRef.current = element;
        if (typeof ref === "function") ref(element);
        else if (ref) ref.current = element;
      }}
      id={id}
      className={styles.panel}
      // It hangs from the top and gives way at its foot. A white leaves the list as long as the wheel does, so nothing
      // moves under the press that changes one for the other. A long list is as tall whatever is found.
      style={{ width: LIGHTS_PANEL_PX, top: ROOM_MAP_FIT_INSETS.top, maxHeight: tallest, height: isLong && shown !== "one" ? tallest : undefined, "--lights-now": colour ?? "var(--lm-ink-faint)" } as CSSProperties}
      aria-label={t("roomMap:view.lights.label")}
      onKeyDown={onKeyDown}
      data-testid="room-lights-panel"
    >
      {shown !== "one" && (
        <>
          {isLong && (
            <label className={styles.search}>
              <IconSearch />
              <input
                type="text"
                value={query}
                placeholder={t("roomMap:view.list.search", { total: listed.length })}
                aria-label={t("roomMap:view.list.search", { total: listed.length })}
                spellCheck={false}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowDown") return;
                  event.preventDefault();
                  rootRef.current?.querySelector<HTMLElement>('[data-row][tabindex="0"]')?.focus();
                }}
              />
            </label>
          )}
          <div className={styles.pinned}>
            <button type="button" {...tileProps(ALL)} className={styles.row} data-row={ALL} aria-pressed={isAll}
              onClick={(event) => {
                byKeys.current = event.detail === 0;
                leadOn([]);
                onPickAll([]);
              }}
            >
              <span className={styles.glyph}>
                <AllLightsGlyph />
              </span>
              <span className={styles.name}>{t("roomMap:view.list.all")}</span>
              {paints.isOn && <span className={styles.dot} style={{ background: paints.all }} aria-hidden="true" />}
            </button>
          </div>
          <div className={styles.list}>
            {groups.map(({ id: group, label, hasHead, lights }) => (
              <div key={group} role="group" aria-label={label}>
                {hasHead && (
                  <button
                    type="button"
                    {...tileProps(headId(group))}
                    className={styles.head}
                    aria-label={`${label}, ${t("roomMap:view.lightCount", { count: lights.length })}`}
                    onClick={(event) => {
                      byKeys.current = event.detail === 0;
                      const ids = lights.map((one) => one.id);
                      const next = event.shiftKey ? [...new Set([...isPicked, ...ids])] : ids;
                      if (!event.shiftKey) leadOn(next);
                      onPickAll(next);
                    }}
                  >
                    <span className={styles.name}>{label}</span>
                    <span>{lights.length}</span>
                  </button>
                )}
                {lights.map((one) => row(one))}
              </div>
            ))}
            {found.length === 0 && listed.length > 0 && (
              <p className={styles.none} role="status">
                {t("roomMap:view.list.none")}
              </p>
            )}
          </div>
        </>
      )}
      {/* One leads on by its press, several once there are no more to add. */}
      {shown === "list" && ticks && (
        <button
          type="button"
          className={styles.on}
          onClick={(event) => {
            byKeys.current = event.detail === 0;
            setPage("one");
          }}
        >
          <span className={styles.title}>{t("roomMap:view.lightCount", { count: picked.length })}</span>
          <IconBack />
        </button>
      )}
      {shown !== "list" && (
        <Picked
          only={only}
          paints={paints}
          count={picked.length}
          total={listed.length}
          controls={only && controlsOf(only)}
          onScreenOfAll={onScreenOfAll}
          back={
            shown === "one" ? (
              <IconButton
                label={t("roomMap:view.list.back")}
                icon={<IconBack />}
                data-back=""
                onClick={(event) => {
                  byKeys.current = event.detail === 0;
                  setPage("list");
                }}
              />
            ) : null
          }
        />
      )}
    </aside>
  );
}

/** What is picked, by name, and what can be done with it. As tall for all of them as for one: the list over it stays
 *  where it is pressed. */
function Picked({ only, count, total, controls, onScreenOfAll, paints, back }: { only: ListedLight | null; count: number; total: number; controls: LightControls | null; onScreenOfAll: OnScreenPress | null; paints: LightPaint; back: ReactNode }) {
  const { t } = useTranslation();
  const lights = (n: number) => t("roomMap:view.lightCount", { count: n });
  const { blink = null, turn = null } = controls ?? {};
  const onScreen = only ? (controls?.onScreen ?? null) : count === 0 ? onScreenOfAll : null;
  const { along } = paints;
  const focus = useKeptFocus<HTMLDivElement>(`${paints.takeBack?.label}:${paints.elsewhere !== null}`);
  const line = only ? (only.word ? t(only.word) : (turn?.hint ?? null)) : count === 0 ? lights(total) : null;
  return (
    <div {...focus} className={cx(styles.picked, back !== null && styles.alone)}>
      <div className={styles.controls}>
        {back}
        <span className={styles.who}>
          <span className={styles.heading} data-testid="list-heading">
            <span className={styles.title}>{only ? only.light.name : count > 0 ? lights(count) : t("roomMap:view.list.all")}</span>
            {along?.chosen && <span className={styles.reach}>{` · ${reachName(along.parts, along.chosen, t)}`}</span>}
          </span>
          {paints.takeBack ? (
            <button type="button" className={cx(styles.line, styles.takeBack)} onClick={paints.takeBack.onPress} data-testid="list-take-back">
              {t(paints.takeBack.label)}
            </button>
          ) : (
            line && <span className={styles.line}>{line}</span>
          )}
        </span>
        {blink && (
          <IconButton
            label={t(blink.busy ? "hue:channelMap.identifying" : "roomMap:view.identify")}
            title={blink.blocked ?? t(blink.busy ? "hue:channelMap.identifying" : "roomMap:view.identifyHint")}
            icon={<IconIdentify />}
            className={cx(styles.blink, blink.busy && styles.blinking)}
            // Not `disabled`: the reason is its tooltip.
            aria-disabled={blink.blocked !== null || undefined}
            aria-busy={blink.busy || undefined}
            onClick={blink.blocked !== null || blink.busy ? undefined : blink.onPress}
            data-testid="list-blink"
          />
        )}
        {only && turn && <Toggle checked={turn.on} label={turn.hint ? `${only.light.name}. ${turn.hint}` : only.light.name} disabled={turn.busy} onChange={turn.onChange} data-testid="list-switch" />}
      </div>
      {onScreen && (
        <button
          type="button"
          className={styles.onScreen}
          // Not `disabled`: the reason is its tooltip.
          aria-disabled={onScreen.blocked !== null || undefined}
          title={onScreen.blocked ?? t("hue:look.setWhere")}
          onClick={onScreen.blocked === null ? onScreen.onPress : undefined}
          data-testid="list-on-screen"
        >
          <IconOnScreen />
          {t("hue:look.set")}
        </button>
      )}
      {blink?.failure && (
        <p className={styles.why} role="status">
          {blink.failure}
        </p>
      )}
      {paints.isFull && (
        <p className={styles.why} role="status" data-testid="list-full">
          {t("roomMap:view.list.full")}
        </p>
      )}
      <LightPaintControls paints={paints} />
      {paints.without.length > 0 && (
        <p className={styles.without} data-testid="list-without">
          {t("roomMap:view.list.withoutColour", { name: paints.without.length === 1 ? paints.without[0]!.light.name : lights(paints.without.length) })}
        </p>
      )}
    </div>
  );
}
