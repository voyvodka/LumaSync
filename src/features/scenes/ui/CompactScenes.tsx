import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";

import { useAppHasLights } from "@/features/mode/state/lightingControl";
import { useNavigationActions } from "@/features/shell/navigationStore";
import type { ScenePlay } from "@/shared/contracts/lightingRuntime";
import { LIGHTING_MODE_KIND, type LightingModeConfig } from "@/shared/contracts/mode";
import { SECTION_IDS } from "@/shared/contracts/shell";
import { cx } from "@/shared/lib/cx";
import { useRadioGroup } from "@/shared/lib/useRadioGroup";
import { IconCheck } from "@/shared/ui/icons";
import { Popover } from "@/shared/ui/Popover/Popover";

import { packChips, type PackedChips } from "../model/packChips";
import { sceneName } from "../model/sceneLibrary";
import { setSceneEdit, useSceneEdit } from "../state/scenesStore";
import { useScenePlayer, type SceneChipData } from "../state/useScenePlayer";
import styles from "./CompactScenes.module.css";
import { focusByTestId } from "./focusByTestId";
import { SceneChip, SceneFace } from "./SceneChip";
import chipStyles from "./SceneChip.module.css";

const GAP = 6;

interface CompactScenesProps {
  mode: LightingModeConfig;
  /** False while a test picture has the lights: no scene is the one on. */
  showsMode?: boolean;
  /** No output to light, or a lock: the scenes cannot be played. */
  disabled: boolean;
  /** A choice is in flight: a press waits for it, and nothing dims meanwhile. */
  busy?: boolean;
  onApply: (next: LightingModeConfig, scene: ScenePlay) => void;
}

/**
 * The compact window's scenes: two rows of whole chips and, behind "All", the rest. Playing one is all
 * that happens here; making, editing and sorting them is the full window's, one press away.
 */
export function CompactScenes({ mode, showsMode = true, disabled, busy = false, onApply }: CompactScenesProps) {
  const { t } = useTranslation();
  const { scenes, chips, smoothing, play } = useScenePlayer(mode, onApply, showsMode);
  const edit = useSceneEdit();
  const forApp = useAppHasLights();
  const { goToSection, switchUIMode } = useNavigationActions();

  // The page is chosen first, so the full window opens on it.
  const openFull = async () => {
    await goToSection(SECTION_IDS.LIGHTS);
    await switchUIMode("full", { errand: true });
    focusByTestId("scene-edit-name");
  };

  const scene = scenes.find(({ id }) => id === edit?.sceneId);
  // One whose scene is gone has nothing to go back to: the full window closes it.
  if (edit && (scene || edit.sceneId === null)) {
    return (
      <FullLink
        text={scene ? t("lights:scenes.editingQuoted", { name: sceneName(scene, t) }) : t("lights:scenes.making")}
        action={t("lights:scenes.continueEdit")}
        onPress={() => void openFull()}
        testId="compact-scene-continue"
      />
    );
  }
  if (chips.length === 0) {
    // A scene is made from the light that runs.
    const off = mode.kind === LIGHTING_MODE_KIND.OFF;
    return (
      <FullLink
        text={t(off && !disabled ? "lights:scenes.saveNeedsLight" : "lights:scenes.none")}
        action={t("lights:scenes.addScene")}
        disabled={disabled || off}
        onPress={() => {
          setSceneEdit({ sceneId: null, name: "", before: { mode, smoothing, forApp } });
          void openFull();
        }}
        testId="compact-scene-add"
      />
    );
  }

  const pick = (id: string) => {
    const picked = scenes.find((candidate) => candidate.id === id);
    if (busy || !picked) return;
    void play(picked).catch((error: unknown) => console.error("[LumaSync] applying the scene failed:", error));
  };
  return <SceneRows chips={chips} disabled={disabled} onPick={pick} />;
}

/** One line in the scenes' place that leads on in the full window. */
function FullLink({ text, action, disabled, onPress, testId }: { text: string; action: string; disabled?: boolean; onPress: () => void; testId: string }) {
  return (
    <button type="button" className={styles.link} disabled={disabled} onClick={onPress} data-testid={testId}>
      <span className={styles.linkText}>{text}</span>
      <span className={styles.linkAction}>
        {action} <span aria-hidden>›</span>
      </span>
    </button>
  );
}

interface SceneRowsProps {
  chips: readonly SceneChipData[];
  disabled: boolean;
  onPick: (id: string) => void;
}

function SceneRows({ chips, disabled, onPick }: SceneRowsProps) {
  const { t } = useTranslation();
  const boxRef = useRef<HTMLDivElement | null>(null);
  const rulerRef = useRef<HTMLDivElement | null>(null);
  const allRef = useRef<HTMLButtonElement | null>(null);
  const [packed, setPacked] = useState<PackedChips>({ rows: [chips.map(({ id }) => id)], more: false });
  const [open, setOpen] = useState(false);
  // A pick lands with a small scale-in; the one already chosen when the window opens does not.
  const [picked, setPicked] = useState<string | null>(null);
  const listId = useId();

  // Measured on copies out of sight: a chip in the rows is stretched to fill them.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the names and the count are what change a width
  useLayoutEffect(() => {
    const box = boxRef.current;
    const ruler = rulerRef.current;
    if (!box || !ruler) return undefined;
    const measure = () => {
      // Nothing is laid out yet: the observer comes back with the width.
      if (box.clientWidth === 0) return;
      const [all, ...copies] = [...ruler.children] as HTMLElement[];
      const widths = copies.map((copy, i) => ({ id: chips[i]!.id, width: copy.offsetWidth }));
      const next = packChips(widths, box.clientWidth, GAP, all!.offsetWidth);
      setPacked((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    // The ruler too: its width moves when the font arrives after the first measure.
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(ruler);
    return () => observer.disconnect();
  }, [chips.map(({ id, name }) => `${id}:${name}`).join("\n"), t]);

  const shown = packed.rows.flat();
  const active = chips.find((chip) => chip.active);
  const hiddenActive = active && !shown.includes(active.id) ? active : undefined;
  const pick = (id: string) => {
    setPicked(id);
    onPick(id);
  };
  const { itemProps } = useRadioGroup({
    values: shown,
    value: active && !hiddenActive ? active.id : null,
    onChange: pick,
    isDisabled: (id) => disabled || chips.find((chip) => chip.id === id)?.unavailable === true,
  });
  const count = <span className={styles.count}>{chips.length}</span>;

  return (
    <div ref={boxRef} className={styles.box}>
      <div ref={rulerRef} className={styles.ruler} aria-hidden>
        {/* With the running scene's colour, so the chips stay put when one behind it is picked. */}
        <span className={cx(chipStyles.chip, styles.all)}>
          <span className={styles.dot} />
          {t("lights:scenes.all")} {count}
        </span>
        {chips.map((chip) => (
          <span key={chip.id} className={cx(chipStyles.chip, styles.chip)}>
            <SceneFace scene={chip} />
          </span>
        ))}
      </div>
      <div role="radiogroup" aria-label={t("lights:scenes.title")} className={styles.rows} style={{ "--row-gap": `${GAP}px` } as CSSProperties}>
        {packed.rows.map((row, i) => {
          const last = i === packed.rows.length - 1;
          return (
            <div key={i === 0 ? "first" : "second"} className={styles.row} data-fill={!(last && packed.more) && row.length > 1 ? "" : undefined}>
              {row.map((id) => {
                const chip = chips.find((candidate) => candidate.id === id);
                return chip ? (
                  <SceneChip
                    key={id}
                    scene={chip}
                    item={itemProps(id)}
                    disabled={disabled}
                    className={styles.chip}
                    data-picked={picked === id || undefined}
                  />
                ) : null;
              })}
              {last && packed.more ? (
                <button
                  ref={allRef}
                  type="button"
                  className={cx(chipStyles.chip, styles.all)}
                  aria-label={
                    hiddenActive
                      ? t("lights:scenes.allPlaying", { count: chips.length, name: hiddenActive.name })
                      : t("lights:scenes.allCount", { count: chips.length })
                  }
                  aria-expanded={open}
                  aria-haspopup="dialog"
                  aria-controls={open ? listId : undefined}
                  data-active={hiddenActive ? "" : undefined}
                  onClick={() => setOpen((was) => !was)}
                  data-testid="scenes-all"
                >
                  {hiddenActive ? (
                    <span className={styles.dot} style={{ background: hiddenActive.swatch }} aria-hidden />
                  ) : null}
                  {t("lights:scenes.all")} {count}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={allRef}
        side="below"
        width={236}
        id={listId}
        label={t("lights:scenes.title")}
        role="dialog"
        childScrolls
      >
        <SceneList
          chips={chips}
          disabled={disabled}
          onPick={pick}
          onDone={() => {
            setOpen(false);
            allRef.current?.focus();
          }}
        />
      </Popover>
    </div>
  );
}

/** Every scene with its whole name. The arrows try them one after the other; a press takes one and is done. */
function SceneList({ chips, disabled, onPick, onDone }: SceneRowsProps & { onDone: () => void }) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLDivElement | null>(null);
  const { itemProps } = useRadioGroup({
    values: chips.map(({ id }) => id),
    value: chips.find((chip) => chip.active)?.id ?? null,
    onChange: onPick,
    isDisabled: (id) => disabled || chips.find((chip) => chip.id === id)?.unavailable === true,
  });
  useLayoutEffect(() => {
    const list = listRef.current;
    const start = list?.querySelector<HTMLElement>('[tabindex="0"]');
    if (!list || !start) return undefined;
    start.focus({ preventScroll: true });
    // The popover gives the list its height only once it has measured it, so the scene that plays is
    // brought into view at each new height, until the user looks around.
    const show = () => start.scrollIntoView?.({ block: "nearest" });
    show();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(show);
    observer.observe(list);
    const leave = () => observer.disconnect();
    const looks = ["wheel", "pointerdown", "keydown"] as const;
    for (const event of looks) list.addEventListener(event, leave, { passive: true });
    return () => {
      leave();
      for (const event of looks) list.removeEventListener(event, leave);
    };
  }, []);
  return (
    <div ref={listRef} className={styles.list} role="radiogroup" aria-label={t("lights:scenes.title")}>
      {chips.map((chip) => {
        const item = itemProps(chip.id);
        return (
          <button
            key={chip.id}
            type="button"
            {...item}
            className={styles.entry}
            disabled={disabled || chip.unavailable}
            title={chip.unavailable ? t("lights:scenes.unavailable") : undefined}
            onClick={() => {
              item.onClick();
              onDone();
            }}
            data-testid={`scene-entry-${chip.id}`}
          >
            <SceneFace scene={chip} />
            {chip.active ? (
              <span className={styles.check} aria-hidden>
                <IconCheck />
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
