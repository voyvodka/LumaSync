// OnScreenApp — root of the `on-screen-area` window: what is set on the real screen. The film runs on under it, as
// dark as each place counts little for the lamp being set; the bar has the other lamps.
// docs/architecture/ui-and-shell.md, "Set on the screen".

import { type CSSProperties, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { usePreference } from "@/features/persistence/preferences";
import { shellStore } from "@/features/persistence/shellStore";
import { OUTPUT_DELAY_RANGE_MS } from "@/shared/contracts/mode";
import { type AreaSession, ON_SCREEN_STATUS, type OnScreenLamp, type OpenSession, type SetOnScreenDelayPayload, type SetOnScreenLookPayload, TEST_SCENES, type TestScene } from "@/shared/contracts/onScreen";
import type { HueLookAt } from "@/shared/contracts/roomMap";
import { StripOnScreen } from "@/features/calibration/ui/screen/StripOnScreen";
import { cx } from "@/shared/lib/cx";
import { RangeRow } from "@/shared/ui/RangeRow/RangeRow";

import { looksWith, middleOf, reachTo, stepAfterKey, stepOf } from "../model/lookStep";
import { closeOnScreen, openOnScreen, setOnScreenDelay, setOnScreenLook, setOnScreenPicture, touchOnScreen } from "../onScreenApi";
import { createDragSender } from "../state/dragSender";
import { useDelay } from "../state/useDelay";
import { useLightAreas } from "../state/useLightAreas";
import { type ListenLampColours, useOnScreenColours } from "../state/useOnScreenColours";
import { useOnScreenSession } from "../state/useOnScreenSession";
import { LampDot } from "./LampDot";
import { LookPad } from "./LookPad";
import styles from "./OnScreenApp.module.css";

/** A key held down or a wheel turned is let go this long after its last step. */
const LET_GO_MS = 400;
/** Rust ends a session nobody touches after a minute, so it need not hear of every key. */
const TOUCH_MS = 1000;
/** How much wider one line of a wheel makes it. */
const WHEEL_WIDER = 0.0012;
/** The bar over a test scene goes this long after the last move. */
const STILL_MS = 3000;
/** Below this the bar stands at the top, or it would lie on the area. */
const LOW = 0.68;

export function OnScreenApp() {
  const session = useOnScreenSession();
  useTouches();
  // The window outlives its session, hidden, and is there before the first answer.
  if (session?.state !== "open") return null;
  if (session.show === "area") return <Area session={session} />;
  if (session.show === "strip") return <StripOnScreen key={session.stripId} session={session} />;
  return session.show === "delay" ? <Delay session={session} /> : <Scenes session={session} />;
}

function useTouches() {
  useEffect(() => {
    let last = -TOUCH_MS;
    const touch = () => {
      const now = performance.now();
      if (now - last < TOUCH_MS) return;
      last = now;
      void touchOnScreen();
    };
    const stay = (event: Event) => event.preventDefault();
    window.addEventListener("keydown", touch, true);
    window.addEventListener("pointerdown", touch, true);
    window.addEventListener("contextmenu", stay);
    return () => {
      window.removeEventListener("keydown", touch, true);
      window.removeEventListener("pointerdown", touch, true);
      window.removeEventListener("contextmenu", stay);
    };
  }, []);
}

/** What a key, a wheel or a slider has changed is let go once it has been still for a moment, or at once when something
 *  else comes. */
function useLetGo() {
  const waiting = useRef<{ timer: ReturnType<typeof setTimeout>; save: () => void } | null>(null);
  const forgetSave = useCallback(() => {
    if (waiting.current) clearTimeout(waiting.current.timer);
    waiting.current = null;
  }, []);
  const saveNow = useCallback(() => {
    const now = waiting.current;
    forgetSave();
    now?.save();
  }, [forgetSave]);
  const saveSoon = useCallback(
    (save: () => void) => {
      forgetSave();
      waiting.current = { timer: setTimeout(saveNow, LET_GO_MS), save };
    },
    [forgetSave, saveNow],
  );
  useEffect(() => saveNow, [saveNow]);
  return { saveSoon, saveNow, forgetSave };
}

/** Rust answers a lamp and a picture that were sent back; what comes of the rest ends the session. */
const SAID: Partial<Record<string, TranslationKey>> = {
  [ON_SCREEN_STATUS.SAVE_FAILED]: "hue:look.saveFailed",
  [ON_SCREEN_STATUS.OPEN_FAILED]: "hue:look.pictureFailed",
};

/** An area was moved in this run of the app. The window is kept from one session to the next and only loaded anew. */
const HAS_MOVED = "lumasync-area-moved";

const keyOf = ({ channelIds }: Pick<OnScreenLamp, "channelIds">) => channelIds.join();

function Area({ session }: { session: AreaSession }) {
  const { t } = useTranslation();
  const listen = useOnScreenColours();
  // An event brings the same lights in a new array, and where they look would be read anew with each.
  const asked = JSON.stringify(session.lights);
  const lights = useMemo(() => JSON.parse(asked) as AreaSession["lights"], [asked]);
  const areas = useLightAreas(session.areaId, lights);

  const [pickedId, setPickedId] = useState(session.channelId);
  const lamp = session.lamps.find(({ channelIds }) => channelIds.includes(pickedId)) ?? session.lamps[0];

  const [isHeld, setIsHeld] = useState(false);
  const [barY, setBarY] = useState(0);
  /** What each lamp was set to here, `null` for by itself. The room is read again after a save, this is ahead of it. */
  const [set, setSet] = useState<ReadonlyMap<string, HueLookAt | null>>(new Map());
  const [trouble, setTrouble] = useState<TranslationKey | null>(null);
  const [hasMoved, setHasMoved] = useState(() => sessionStorage.getItem(HAS_MOVED) !== null);

  const forget = useCallback((key: string) => setSet((before) => new Map([...before].filter(([other]) => other !== key))), []);
  const [sender] = useState(() =>
    createDragSender<SetOnScreenLookPayload>(async (look) => {
      const { code } = await setOnScreenLook(look);
      if (code !== ON_SCREEN_STATUS.SAVE_FAILED) return;
      setTrouble("hue:look.saveFailed");
      forget(keyOf(look));
    }, keyOf),
  );

  const { saveSoon, saveNow, forgetSave } = useLetGo();
  // Another lamp was pressed in the app's window. What a key has just set of the one before is saved for that one.
  useEffect(() => {
    saveNow();
    setPickedId(session.channelId);
  }, [session.channelId, saveNow]);

  const parts = useMemo(() => (lamp && areas ? lamp.channelIds.flatMap((id) => areas.byChannel.get(id) ?? []) : []), [lamp, areas]);
  const chosen = lamp && set.get(keyOf(lamp));
  const step = useMemo(() => (chosen === undefined ? stepOf(parts) : chosen), [chosen, parts]);

  const change = useCallback(
    (lookAt: HueLookAt | null, isLetGo: boolean) => {
      if (!lamp) return;
      const { channelIds } = lamp;
      if (lookAt && (lookAt.dx !== (step?.dx ?? 0) || lookAt.dy !== (step?.dy ?? 0))) {
        sessionStorage.setItem(HAS_MOVED, "1");
        setHasMoved(true);
      }
      forgetSave();
      setTrouble(null);
      setIsHeld(!isLetGo);
      setSet((before) => new Map(before).set(keyOf(lamp), lookAt));
      sender.push({ channelIds, lookAt, keep: isLetGo });
    },
    [lamp, sender, forgetSave, step],
  );
  const nudge = useCallback(
    (lookAt: HueLookAt) => {
      change(lookAt, false);
      saveSoon(() => change(lookAt, true));
    },
    [change, saveSoon],
  );

  const done = useCallback(() => {
    saveNow();
    void sender.settled().then(() => closeOnScreen());
  }, [saveNow, sender]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") return done();
      const next = parts.length > 0 ? stepAfterKey(event, parts, step) : null;
      if (!next) return;
      event.preventDefault();
      nudge(next);
    };
    const onWheel = (event: WheelEvent) => {
      const reach = parts.length > 0 ? (step?.reach ?? parts[0]!.own.reach) : null;
      if (reach !== null && event.deltaY !== 0) nudge(reachTo(step, reach * Math.exp(-event.deltaY * WHEEL_WIDER)));
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", onWheel);
    };
  }, [done, nudge, parts, step]);

  const pick = (next: OnScreenLamp) => {
    const [channelId] = next.channelIds;
    if (channelId === undefined || next === lamp) return;
    saveNow();
    setPickedId(channelId);
    setTrouble(null);
    const { areaId, lamps } = session;
    void openOnScreen({ show: "area", areaId, channelId, lamps, lights });
  };
  const [isChoosing, setIsChoosing] = useState(false);
  const showPicture = (scene: TestScene | null) => {
    setTrouble(null);
    setIsChoosing(false);
    void setOnScreenPicture(scene).then(({ status }) => setTrouble(SAID[status.code] ?? null));
  };

  const middleY = parts.length > 0 && areas ? middleOf(looksWith(parts, step, areas.shareByHand)).y : 0;
  // Not while it is dragged: the bar would jump under the hand.
  useEffect(() => {
    if (!isHeld) setBarY(middleY);
  }, [isHeld, middleY]);
  return (
    <div className={styles.window}>
      <Picture session={session}>
        {lamp && areas && parts.length > 0 ? (
          <LookPad
            areas={parts}
            step={step}
            // The film's own, as the lights read it: the drawing lies inside the black bars.
            aspect={(areas.aspect * session.content.width) / session.content.height}
            shareByHand={areas.shareByHand}
            label={t("hue:look.drawing", { name: lamp.name })}
            onStep={change}
          />
        ) : null}
      </Picture>
      <Bar at={barY < LOW ? "bottom" : "top"} label={t("hue:look.title")} explains={hasMoved ? null : t("hue:look.explain")} line={trouble ? t(trouble) : session.starting ? t("hue:look.starting") : null} isTrouble={trouble !== null}
        above={
          isChoosing ? (
            <SceneButtons scenes={lastFirst(session.testScene)} shown={session.picture ? session.testScene : null} onOwn={session.picture ? () => showPicture(null) : null} onPick={showPicture} />
          ) : null
        }
      >
        <Lamps lamps={session.lamps} picked={lamp} listen={listen} onPick={pick} />
        <span className={styles.rule} aria-hidden />
        <button type="button" className={styles.button} aria-pressed={session.picture} aria-expanded={isChoosing} disabled={session.starting} onClick={() => setIsChoosing(!isChoosing)} data-testid="on-screen-picture">
          {t("hue:look.picture")}
        </button>
        <button type="button" className={styles.button} disabled={step === null} onClick={() => change(null, true)} data-testid="on-screen-reset">
          {t("hue:look.reset")}
        </button>
        <Done onDone={done} />
      </Bar>
    </div>
  );
}

const SCENE_NAME = {
  edgeTour: "lights:testScenes.names.edgeTour",
  spiral: "lights:testScenes.names.spiral",
  sunset: "lights:testScenes.names.sunset",
  colorFields: "lights:testScenes.names.colorFields",
  letterbox: "lights:testScenes.names.letterbox",
} as const satisfies Record<TestScene, TranslationKey>;

const lastFirst = (last: TestScene): TestScene[] => [last, ...TEST_SCENES.filter((scene) => scene !== last)];

/** `onOwn`: back to what the user has on the screen. */
function SceneButtons({ scenes, shown, onOwn = null, onPick }: { scenes: readonly TestScene[]; shown: TestScene | null; onOwn?: (() => void) | null; onPick: (scene: TestScene) => void }) {
  const { t } = useTranslation();
  const row = useRef<HTMLDivElement>(null);
  // The keys go on from here as it opens.
  useEffect(() => {
    const buttons = row.current;
    (buttons?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? buttons?.querySelector("button"))?.focus();
  }, []);
  return (
    <div ref={row} className={styles.lamps} role="group" aria-label={t("lights:testScenes.open")}>
      {onOwn && (
        <button type="button" className={styles.button} onClick={onOwn} data-testid="on-screen-own">
          {t("lights:testScenes.own")}
        </button>
      )}
      {scenes.map((scene) => (
        <button key={scene} type="button" className={styles.button} aria-pressed={scene === shown} onClick={() => onPick(scene)} data-testid={`on-screen-scene-${scene}`}>
          {t(SCENE_NAME[scene])}
        </button>
      ))}
    </div>
  );
}

/** Nobody has moved the pointer or pressed a key for a while: there is only the picture to look at. */
function useIsStill(): boolean {
  const [isStill, setIsStill] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stir = () => {
      clearTimeout(timer);
      setIsStill(false);
      timer = setTimeout(() => setIsStill(true), STILL_MS);
    };
    stir();
    const events = ["pointermove", "pointerdown", "keydown", "wheel", "focus"] as const;
    for (const event of events) window.addEventListener(event, stir);
    return () => {
      clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, stir);
    };
  }, []);
  return isStill;
}

/** The app's own pictures, one at a time, with nothing of the lights drawn on them. */
function Scenes({ session }: { session: OpenSession }) {
  const { t } = useTranslation();
  const isStill = useIsStill();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && void closeOnScreen();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className={styles.window} data-still={isStill || undefined}>
      <Bar at="bottom" label={t("lights:testScenes.open")} line={session.starting ? t("hue:look.starting") : null}>
        <SceneButtons scenes={TEST_SCENES} shown={session.testScene} onPick={(scene) => void openOnScreen({ show: "scenes", scene })} />
        <span className={styles.rule} aria-hidden />
        <Done onDone={() => void closeOnScreen()} />
      </Bar>
    </div>
  );
}

/** Where the film is, inside its black bars. */
function Picture({ session: { content }, children }: { session: OpenSession; children: ReactNode }) {
  const share = (value: number) => `${value * 100}%`;
  return (
    <div className={styles.picture} style={{ left: share(content.x), top: share(content.y), width: share(content.width), height: share(content.height) }}>
      {children}
    </div>
  );
}

/** Tab goes from lamp to lamp and picks each. No other focus does: the window gives it back to the button that had it,
 *  and the click that brought it here is meant for the lamp that is being set. */
function Lamps({ lamps, picked, listen, onPick }: { lamps: readonly OnScreenLamp[]; picked: OnScreenLamp | undefined; listen: ListenLampColours; onPick: (lamp: OnScreenLamp) => void }) {
  const row = useRef<HTMLDivElement>(null);
  const byTab = useRef(false);
  const pickedKey = picked && keyOf(picked);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the button is found by what is pressed, which is the picked one.
  useEffect(() => {
    row.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
  }, [pickedKey]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      byTab.current = event.type === "keydown" && event.key === "Tab";
    };
    const away = () => {
      byTab.current = false;
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    window.addEventListener("blur", away);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
      window.removeEventListener("blur", away);
    };
  }, []);
  return (
    <div ref={row} className={styles.lamps}>
      {lamps.map((lamp) => (
        <button
          key={keyOf(lamp)}
          type="button"
          className={cx(styles.button, styles.lamp)}
          aria-pressed={lamp === picked}
          onFocus={(event) => {
            if (byTab.current) onPick(lamp);
            event.currentTarget.scrollIntoView?.({ block: "nearest", inline: "nearest" });
          }}
          onClick={() => onPick(lamp)}
          data-testid={`on-screen-lamp-${lamp.channelIds[0]}`}
        >
          <LampDot channelIds={lamp.channelIds} listen={listen} />
          <span className={styles.name}>{lamp.name}</span>
        </button>
      ))}
    </div>
  );
}

function Done({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  return (
    <button type="button" className={cx(styles.button, styles.done)} onClick={onDone} data-testid="on-screen-done">
      {t("hue:look.done")}
    </button>
  );
}

function Delay({ session }: { session: OpenSession }) {
  const { t } = useTranslation();
  const result = useDelay();
  /** As set, `null` until it is read. */
  const [held, setHeld] = useState<number | null>(null);
  const [trouble, setTrouble] = useState<TranslationKey | null>(null);
  useEffect(() => {
    void shellStore.load().then(({ lightingMode }) => setHeld((now) => now ?? lightingMode?.ambilight?.outputDelayMs ?? 0));
  }, []);
  const [sender] = useState(() =>
    createDragSender<SetOnScreenDelayPayload>(async (delay) => {
      const { code } = await setOnScreenDelay(delay);
      if (code === ON_SCREEN_STATUS.SAVE_FAILED) setTrouble("lights:delay.saveFailed");
    }),
  );
  const { saveSoon, saveNow } = useLetGo();
  const change = (delayMs: number) => {
    setTrouble(null);
    setHeld(delayMs);
    sender.push({ delayMs, keep: false });
    saveSoon(() => sender.push({ delayMs, keep: true }));
  };
  const done = useCallback(() => {
    saveNow();
    void sender.settled().then(() => closeOnScreen());
  }, [saveNow, sender]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && done();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [done]);

  const isMeasured = result !== null && result.samplesMs.length > 0;
  const isUnseen = result !== null && !isMeasured && result.dropped > 0;
  return (
    <div className={styles.window}>
      <Bar at="bottom" label={t("lights:signal.profile.delay")} line={trouble ? t(trouble) : null} isTrouble={trouble !== null}>
        <RangeRow
          // Drawn anew once it is read, or the thumb would glide there from none.
          key={held === null ? "unread" : "read"}
          className={styles.delay}
          label={t("lights:signal.profile.delay")}
          valueLabel={(v) => t("lights:signal.profile.delayValue", { ms: Math.round(v) })}
          min={OUTPUT_DELAY_RANGE_MS.min}
          max={OUTPUT_DELAY_RANGE_MS.max}
          step={10}
          value={held ?? 0}
          disabled={held === null}
          onChange={change}
          testId="on-screen-delay-slider"
        />
        <span className={styles.value} role="status" data-testid="on-screen-delay">
          {isMeasured
            ? t("lights:delay.toLights", { ms: Math.round(result.medianMs) })
            : t(isUnseen ? "lights:delay.unseen" : session.starting ? "hue:look.starting" : "lights:delay.measuring")}
        </span>
        <Done onDone={done} />
      </Bar>
    </div>
  );
}

function Bar({ at, label, explains = null, line, isTrouble = false, above = null, children }: { at: "top" | "bottom"; label: string; explains?: string | null; line: string | null; isTrouble?: boolean; above?: ReactNode; children: ReactNode }) {
  const zoom = usePreference("uiZoom") / 100;
  const explainsId = useId();
  return (
    <div className={styles.bar} data-at={at} style={{ zoom } as CSSProperties} role="toolbar" aria-label={label} aria-describedby={explains ? explainsId : undefined} data-testid="on-screen-bar">
      {explains ? (
        <p id={explainsId} className={cx(styles.line, styles.explains)} data-testid="on-screen-explains">
          {explains}
        </p>
      ) : null}
      {line ? (
        <p className={styles.line} data-tone={isTrouble ? "trouble" : undefined} role={isTrouble ? "alert" : "status"}>
          {line}
        </p>
      ) : null}
      {above ? <div className={cx(styles.controls, styles.above)}>{above}</div> : null}
      <div className={styles.controls}>{children}</div>
    </div>
  );
}
