import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useAppHasLights } from "@/features/mode/state/lightingControl";
import { getPreference, setPreference } from "@/features/persistence/preferences";
import type { ScenePlay } from "@/shared/contracts/lightingRuntime";
import type { LightingModeConfig } from "@/shared/contracts/mode";
import { SCENE_LIMITS, type StoredScene } from "@/shared/contracts/scenes";
import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { IconPlus, IconSliders } from "@/shared/ui/icons";
import { Popover } from "@/shared/ui/Popover/Popover";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";

import {
  SUGGESTED_SCENES,
  SUGGESTED_SCENE_ORDER,
  isLibraryLook,
  isSceneAvailable,
  saidInFull,
  sceneFromMode,
  sceneLevel,
  sceneMatches,
  sceneName,
  sceneSwatch,
  suggestedScene,
  withScene,
  withSceneLook,
  withSceneName,
  type SceneLook,
} from "../model/sceneLibrary";
import { editScenes, getSceneEdit, setSceneEdit, useSceneEdit } from "../state/scenesStore";
import { useScenePlayer, withResponse } from "../state/useScenePlayer";
import { focusByTestId } from "./focusByTestId";
import chipStyles from "./SceneChip.module.css";
import { SceneEditBar } from "./SceneEditBar";
import { SceneLibrary } from "./SceneLibrary";
import { ScenesRow } from "./ScenesRow";
import styles from "./ScenesRow.module.css";

interface ScenesProps {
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
 * The user's scenes under the mode strip, with making a new one and the library beside them. A scene
 * is made or edited with the page's own controls: the row gives way, in place, to a bar naming it,
 * the light previews every change, and Save writes it while Cancel puts the light back as it was.
 */
export function Scenes({ mode, showsMode = true, disabled, busy = false, onApply }: ScenesProps) {
  const { t } = useTranslation();
  const { scenes, chips, activeId, smoothing, play, show } = useScenePlayer(mode, onApply, showsMode);
  const edit = useSceneEdit();
  const forApp = useAppHasLights();
  const [libraryOpen, setLibraryOpen] = useState(false);
  // Keyed, so the same words said twice are announced twice.
  const [announce, setAnnounce] = useState({ text: "", key: 0 });
  const [saveFailed, setSaveFailed] = useState(false);
  const say = (text: string) => setAnnounce(({ key }) => ({ text, key: key + 1 }));
  const libraryRef = useRef<HTMLButtonElement | null>(null);
  const libraryId = useId();

  const look = sceneFromMode(mode, smoothing);
  const full = scenes.length >= SCENE_LIMITS.maxScenes;
  const editedScene = edit?.sceneId ? scenes.find((scene) => scene.id === edit.sceneId) : undefined;
  // The scene went while it was open — deleted from another window: nothing is left to write into.
  const orphaned = Boolean(edit?.sceneId && !editedScene);
  // An app's light came over the one that was edited, or went with it, while the page was out of sight. What
  // runs now is another light, and Save would write that one.
  const strayed = edit !== null && mode.kind !== "off" && edit.before.forApp !== forApp;
  const over = orphaned || strayed;
  useEffect(() => {
    if (over) setSceneEdit(null);
  }, [over]);

  // The scene an edit opened on is played as it opens; a Cancel before that lands must stop it
  // landing, or the scene stayed applied with Cancel believing nothing had moved.
  const playToken = useRef(0);
  const opening = useRef<Promise<void> | null>(null);

  const pick = (id: string) => {
    const scene = scenes.find((s) => s.id === id);
    if (busy || !scene) return;
    void play(scene).catch((error: unknown) => console.error("[LumaSync] applying the scene failed:", error));
  };

  const openEdit = (sceneId: string | null) => {
    if (busy || disabled || edit) return;
    const scene = sceneId ? scenes.find((s) => s.id === sceneId) : undefined;
    if (sceneId && (!scene || !isSceneAvailable(scene))) return;
    setSaveFailed(false);
    setSceneEdit({ sceneId, name: scene?.name ?? "", before: { mode, smoothing, forApp } });
    focusByTestId("scene-edit-name");
    if (scene && scene.id !== activeId) {
      const token = ++playToken.current;
      opening.current = show(scene, () => token === playToken.current).catch((error: unknown) => console.error("[LumaSync] applying the scene failed:", error));
    }
  };

  const closeEdit = (focusTestId: string) => {
    setSceneEdit(null);
    focusByTestId(focusTestId);
  };

  // The look as it would be saved, keeping a library scene's name until the user gives it another.
  const draft: StoredScene | null = look ? { id: "draft", ...look, suggestedId: editedScene?.suggestedId } : null;

  const save = () => {
    if (!edit || !look || (edit.sceneId === null && full)) return;
    const { sceneId, name } = edit;
    // Only renamed, or put back to how it came: it goes on following the user's brightness.
    const saved: SceneLook =
      suggestedId && isLibraryLook(suggestedId, mode, smoothing) ? SUGGESTED_SCENES[suggestedId] : look;
    // Minted outside the edit: it runs twice, on this window's list and on the stored one.
    const id = sceneId ?? crypto.randomUUID();
    const written = (list: readonly StoredScene[]) =>
      withSceneName(sceneId ? withSceneLook(list, id, structuredClone(saved)) : withScene(list, { id, ...look }), id, name);
    const shownName = name.trim() || (draft ? sceneName(draft, t) : "");
    setSaveFailed(false);
    editScenes(written).then(
      () => say(t("lights:scenes.savedNamed", { name: shownName })),
      (error: unknown) => {
        console.error("[LumaSync] saving the scene failed:", error);
        say(t("lights:scenes.saveFailed"));
        // Another edit opened while this one was being written: it is not taken over.
        if (getSceneEdit() !== null) return;
        // The list went back; the edit comes back with it, so nothing typed or set is lost.
        setSceneEdit(edit);
        setSaveFailed(true);
        focusByTestId("scene-edit-save");
      },
    );
    closeEdit(`scene-${id}`);
  };

  const cancel = () => {
    if (!edit || busy) return;
    const { before, sceneId } = edit;
    const pending = opening.current;
    opening.current = null;
    playToken.current += 1;
    closeEdit(sceneId ? `scene-${sceneId}` : "scene-save");
    // Turned off meanwhile — the power switch, the tray, ⌥1: Cancel does not turn the lights back on.
    if (mode.kind === "off") return;
    const moved = JSON.stringify(before.mode) !== JSON.stringify(mode);
    if (!moved && before.smoothing === smoothing && !pending) return;
    if (forApp) {
      // Its response is its own, and nothing of the edit was saved.
      onApply(saidInFull(withResponse(before.mode, before.smoothing)), { level: before.mode.level ?? null, adjusts: true });
      return;
    }
    void (async () => {
      // The opening play may still be writing the scene's smoothing; it lands first, then goes back.
      if (pending !== null) await pending;
      if (getPreference("lightingIntensityPreset") !== before.smoothing) {
        await setPreference("lightingIntensityPreset", before.smoothing);
        // A write that failed puts the preference back where the edit left it: say so, since the
        // light comes back without its response.
        if (getPreference("lightingIntensityPreset") !== before.smoothing) say(t("lights:scenes.restoreFailed"));
      }
      if (moved || before.smoothing !== smoothing) {
        // As it was, the user's brightness left alone: what the edit was dimmed to was the scene's.
        onApply(saidInFull(before.mode), { level: before.mode.level ?? null, adjusts: true });
      }
    })().catch((error: unknown) => console.error("[LumaSync] putting the light back failed:", error));
  };

  const editing = edit !== null && !over;
  // Where Reset goes: a library scene's own look, else the scene as saved. A new scene has none.
  const suggestedId = SUGGESTED_SCENE_ORDER.find((id) => id === editedScene?.suggestedId);
  const resetTo = editedScene && suggestedId ? suggestedScene(suggestedId, editedScene.id) : editedScene;
  const reset = () => {
    if (!resetTo || busy) return;
    void show(resetTo).catch((error: unknown) => console.error("[LumaSync] resetting the scene failed:", error));
  };

  return (
    <div className={styles.slot}>
      <StateSwap
        state={editing ? "edit" : "row"}
        faces={{
          row: (
            <ScenesRow
              disabled={disabled}
              scenes={chips}
              onPick={pick}
              placeholder={
                <button
                  type="button"
                  className={`${chipStyles.chip} ${chipStyles.ghost}`}
                  disabled={!look || disabled}
                  onClick={() => openEdit(null)}
                  data-testid="scene-save-first"
                >
                  {t("lights:scenes.saveFirst")}
                </button>
              }
              trailing={
                <>
                  <IconButton
                    className={styles.action}
                    label={t("lights:scenes.save")}
                    title={full ? t("lights:scenes.full", { max: SCENE_LIMITS.maxScenes }) : t("lights:scenes.save")}
                    icon={<IconPlus />}
                    disabled={!look || full || disabled}
                    onClick={() => openEdit(null)}
                    data-testid="scene-save"
                  />
                  <IconButton
                    ref={libraryRef}
                    className={styles.action}
                    label={t("lights:scenes.manage")}
                    icon={<IconSliders />}
                    aria-expanded={libraryOpen}
                    aria-controls={libraryOpen ? libraryId : undefined}
                    aria-haspopup="dialog"
                    data-open={libraryOpen || undefined}
                    onClick={() => setLibraryOpen((open) => !open)}
                    data-testid="scene-library-open"
                  />
                </>
              }
            />
          ),
          edit: (
            <SceneEditBar
              label={
                editedScene
                  ? t("lights:scenes.editing", { name: sceneName(editedScene, t) })
                  : t("lights:scenes.save")
              }
              name={edit?.name ?? ""}
              placeholder={draft ? sceneName(draft, t) : editedScene ? sceneName(editedScene, t) : ""}
              swatch={draft ? sceneSwatch(draft) : "var(--lm-panel-2)"}
              canSave={Boolean(look)}
              failed={saveFailed}
              reset={
                resetTo
                  ? {
                      label: t(resetTo === editedScene ? "lights:scenes.resetSaved" : "lights:scenes.resetSuggested"),
                      done:
                        sceneMatches(resetTo, mode, smoothing) &&
                        // One without a level is not back while the light is still at the edit's.
                        (sceneLevel(resetTo) !== null || mode.level == null),
                      onReset: reset,
                    }
                  : undefined
              }
              onName={(name) => edit && setSceneEdit({ ...edit, name })}
              onSave={save}
              onCancel={cancel}
            />
          ),
        }}
      />
      <span key={announce.key} className="sr-only" aria-live="polite">
        {announce.text}
      </span>
      <Popover
        open={libraryOpen}
        onClose={() => setLibraryOpen(false)}
        anchorRef={libraryRef}
        side="below"
        width={256}
        id={libraryId}
        label={t("lights:scenes.manage")}
        role="dialog"
        childScrolls
      >
        <SceneLibrary
          scenes={scenes}
          anchorRef={libraryRef}
          onClose={() => setLibraryOpen(false)}
          onEdit={(id) => {
            setLibraryOpen(false);
            openEdit(id);
          }}
        />
      </Popover>
    </div>
  );
}
