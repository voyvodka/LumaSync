import { useEffect, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";

import { focusByTestId } from "@/features/scenes/ui/focusByTestId";
import { FULL_SCREEN_ROW, type AppLight, type OpenApp, type StoredAppRule } from "@/shared/contracts/appLight";
import { LIGHTING_MODE_KIND } from "@/shared/contracts/mode";
import { isEditableTarget } from "@/shared/lib/editableTarget";
import { isModalOpen } from "@/shared/lib/modalOpen";
import { pressedLetter } from "@/shared/lib/pressedLetter";
import { useUnfinishedWork } from "@/shared/lib/unfinishedWork";
import { useStableCallback } from "@/shared/lib/useStableCallback";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RevealList } from "@/shared/ui/Reveal/RevealList";
import { RowButton, RowNote } from "@/shared/ui/SettingRow/SettingRow";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";

import { ruleName, shownRules, withRule, withRuleBack, withRuleLight, withoutRule } from "../model/appRules";
import { editAppRules, useAppRules, type AppRules } from "../state/appRulesStore";
import { AddApp, useAppSupport } from "./AddApp";
import styles from "./AppLights.module.css";
import { AppRow } from "./AppRow";

/** An app takes the width its name needs; the pages of values give theirs a column. */
const NO_COLUMN = { "--row-label": 0 } as CSSProperties;
/** What an app is added with: the one light every user has. */
const FIRST_LIGHT: AppLight = { kind: LIGHTING_MODE_KIND.AMBILIGHT };

interface Removed {
  rule: StoredAppRule;
  /** The one it stood behind. */
  after: string | null;
}

/** The apps with a light of their own: each with its light, adding one from those open now, and the row
 *  for any other app in full screen. */
export function AppLights() {
  const { t } = useTranslation();
  const { listed, fullScreen } = useAppRules();
  const rules = shownRules(listed);
  const supported = useAppSupport();
  const [removed, setRemoved] = useState<Removed | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  // The user leaves to open the app to be added, and comes back by the tray icon.
  useUnfinishedWork(true);

  /** `undo` is what the line offers after it: only the last change can be taken back. */
  const edit = (change: (rules: AppRules) => AppRules, undo: Removed | null = null) => {
    setSaveFailed(false);
    setRemoved(undo);
    editAppRules(change).catch(() => {
      setRemoved(null);
      setSaveFailed(true);
    });
  };

  const add = ({ match, name }: OpenApp) => {
    const rule: StoredAppRule = { id: crypto.randomUUID(), match, name, ...FIRST_LIGHT };
    edit((now) => ({ ...now, listed: withRule(now.listed, rule) }));
    focusByTestId(`app-light-${rule.id}`);
  };
  const remove = (rule: StoredAppRule, index: number) => {
    edit((now) => ({ ...now, listed: withoutRule(now.listed, rule.id) }), { rule, after: rules[index - 1]?.id ?? null });
    focusByTestId("app-undo");
  };
  const undo = useStableCallback(() => {
    if (!removed) return;
    const { rule, after } = removed;
    edit((now) => ({ ...now, listed: withRuleBack(now.listed, rule, after) }));
    focusByTestId(`app-light-${rule.id}`);
  });

  const offersUndo = removed !== null;
  useEffect(() => {
    if (!offersUndo) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.shiftKey || pressedLetter(event) !== "z") return;
      if (isEditableTarget(event.target) || isModalOpen()) return;
      event.preventDefault();
      undo();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [offersUndo, undo]);

  return (
    <>
      <div className={pageStyles.rows} style={NO_COLUMN} data-testid="app-list">
        <RevealList items={rules} keyOf={({ id }) => id}>
          {(rule) => (
            <AppRow
              row={rule.id}
              name={ruleName(rule)}
              light={rule}
              onPick={(light) => light && edit((now) => ({ ...now, listed: withRuleLight(now.listed, rule.id, light) }))}
              onRemove={() => remove(rule, rules.indexOf(rule))}
            />
          )}
        </RevealList>
      </div>
      <Reveal open={rules.length === 0 && supported !== false}>
        <p className={styles.empty}>{t("settings:apps.empty")}</p>
      </Reveal>
      <div className={styles.addLine} data-waiting={supported === null || undefined}>
        {supported === false ? (
          <p className={styles.unsupported} data-testid="apps-unsupported">
            {t("settings:apps.unsupported")}
          </p>
        ) : (
          <AddApp rules={rules} first={rules.length === 0} onAdd={add} />
        )}
        {/* There before it says anything, so it is read out as it does. */}
        <div className={styles.undo} role="status">
          {removed ? (
            <>
              <span className={styles.undoText}>{t("settings:apps.removed", { name: ruleName(removed.rule) })}</span>
              <RowButton onClick={undo} data-testid="app-undo">
                {t("settings:apps.undo")}
              </RowButton>
            </>
          ) : null}
        </div>
      </div>
      <Reveal open={saveFailed}>
        {saveFailed ? (
          <RowNote tone="error" testId="apps-save-failed">
            {t("settings:apps.saveFailed")}
          </RowNote>
        ) : null}
      </Reveal>
      {supported === false && fullScreen === null ? null : (
        <div className={styles.others}>
          <AppRow
            row={FULL_SCREEN_ROW}
            name={t("settings:apps.others")}
            hint={t("settings:apps.othersHint")}
            light={fullScreen}
            optional
            onPick={(light) => edit((now) => ({ ...now, fullScreen: light }))}
          />
        </div>
      )}
    </>
  );
}
