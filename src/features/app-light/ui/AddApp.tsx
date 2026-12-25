import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { OpenApp, StoredAppRule } from "@/shared/contracts/appLight";
import { IconPlus } from "@/shared/ui/icons";
import { PickerList } from "@/shared/ui/PickerList/PickerList";
import { Popover } from "@/shared/ui/Popover/Popover";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowButton, RowNote } from "@/shared/ui/SettingRow/SettingRow";

import { listOpenApps } from "../appLightApi";
import { appsToAdd } from "../model/appRules";
import styles from "./AppLights.module.css";

const LIST_MAX_PX = 280;

/**
 * Whether the system tells which app is in front, once it has said so this session: a revisit opens on
 * the answer.
 */
let knownSupport: boolean | null = null;

/** Test-only: forget what an earlier case was told. */
export function __resetAppSupportForTests(): void {
  knownSupport = null;
}

/** `null` until the first answer. A list that cannot be read is no answer about the system. */
export function useAppSupport(): boolean | null {
  const [supported, setSupported] = useState(knownSupport);
  useEffect(() => {
    if (knownSupport !== null) return;
    let alive = true;
    const learn = (answer: boolean) => {
      if (alive) setSupported(answer);
    };
    listOpenApps().then(
      (list) => {
        knownSupport = list.supported;
        learn(list.supported);
      },
      (error: unknown) => {
        console.error("[LumaSync] list_open_apps failed:", error);
        learn(true);
      },
    );
    return () => {
      alive = false;
    };
  }, []);
  return supported;
}

interface AddAppProps {
  rules: readonly StoredAppRule[];
  /** Nothing is listed yet: this is the thing to do. */
  first: boolean;
  onAdd: (app: OpenApp) => void;
}

/** "Add app" and the apps open now, the last used first. They are asked for at each press. */
export function AddApp({ rules, first, onAdd }: AddAppProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [offered, setOffered] = useState<OpenApp[]>([]);
  const [failed, setFailed] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const press = useRef(0);
  const listId = useId();

  // An answer that comes after the page is gone, or after another press, opens nothing.
  useEffect(
    () => () => {
      press.current += 1;
    },
    [],
  );

  const show = async () => {
    const mine = ++press.current;
    if (open) {
      setOpen(false);
      return;
    }
    setFailed(false);
    try {
      const { apps } = await listOpenApps();
      if (mine !== press.current) return;
      setOffered(appsToAdd(apps, rules));
      setOpen(true);
    } catch (error) {
      console.error("[LumaSync] list_open_apps failed:", error);
      if (mine === press.current) setFailed(true);
    }
  };

  const close = () => setOpen(false);
  return (
    <>
      <RowButton
        ref={buttonRef}
        primary={first}
        aria-haspopup={offered.length > 0 ? "listbox" : "dialog"}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => void show()}
        className={styles.add}
        data-testid="app-add"
      >
        <IconPlus />
        {t("settings:apps.add")}
      </RowButton>
      {offered.length > 0 ? (
        <PickerList
          open={open}
          onClose={close}
          anchorRef={buttonRef}
          side="below"
          id={listId}
          label={t("settings:apps.open")}
          width="fit"
          items={offered}
          itemKey={({ match }) => JSON.stringify(match)}
          renderItem={({ name }) => <span className={styles.openName}>{name}</span>}
          selectedIndex={-1}
          maxHeight={LIST_MAX_PX}
          onPick={(index) => {
            close();
            const app = offered[index];
            if (app) onAdd(app);
          }}
        />
      ) : (
        <Popover open={open} onClose={close} anchorRef={buttonRef} side="below" width="fit" id={listId} label={t("settings:apps.open")} role="dialog">
          <p className={styles.nothing} role="status">
            {t("settings:apps.noneToAdd")}
          </p>
        </Popover>
      )}
      <Reveal open={failed} className={styles.failed}>
        {failed ? <RowNote tone="error">{t("settings:apps.readFailed")}</RowNote> : null}
      </Reveal>
    </>
  );
}
