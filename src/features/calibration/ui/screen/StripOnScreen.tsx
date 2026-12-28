import { type PointerEvent, useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { closeOnScreen, lightOnScreenStrip, touchOnScreen } from "@/features/light-area/onScreenApi";
import { ON_SCREEN_STATUS, type StripSession } from "@/shared/contracts/onScreen";

import { type Answer, edgeAt, layoutOf, nextQuestion, placeOf, type PressedScreen, type Question, rescaled, routeOf } from "../../model/screenPresses";
import styles from "./StripOnScreen.module.css";

const ASKED = {
  first: "calibration:screen.first",
  led: "calibration:screen.led",
  end: "calibration:screen.end",
  gap: "calibration:screen.gap",
  gapOther: "calibration:screen.gapOther",
} as const satisfies Record<string, TranslationKey>;

const wordsOf = (question: Question): TranslationKey => {
  if (question.ask === "led") return question.led === 0 ? ASKED.first : ASKED.led;
  if (question.ask === "end") return ASKED.end;
  return question.side === 0 ? ASKED.gap : ASKED.gapOther;
};

const windowNow = (): PressedScreen => ({ width: window.innerWidth, height: window.innerHeight });
/** Looking is no touch for Rust, and who moves the pointer is still there. */
const STILL_THERE_MS = 20_000;
/** An arrow's step along the edge, and with ⇧. */
const STEP_PX = 24;
const FINE_PX = 4;

/** A strip that is set up on the screen: one of its LEDs is lit, and is pressed where it is. `screenPresses` says which
 *  comes next and what it comes to; LED Setup has that as a draft. */
export function StripOnScreen({ session: { stripId, leds } }: { session: StripSession }) {
  const { t } = useTranslation();
  const [answers, setAnswers] = useState<readonly Answer[]>([]);
  const [screen, setScreen] = useState(windowNow);
  const [at, setAt] = useState<number | null>(null);
  /** What is lit now. Pressed before that, the place would be the one before. */
  const [lit, setLit] = useState<Question | null>(null);
  /** The strip shows nothing, as Rust or the user says: nothing is pressed until it is lit again. */
  const [unlit, setUnlit] = useState<TranslationKey | null>(null);
  const [tries, setTries] = useState(0);
  const [doesNotFit, setDoesNotFit] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const question = nextQuestion(answers, leds, screen);
  const asked = JSON.stringify(question);

  useEffect(() => {
    let from = windowNow();
    const onSize = () => {
      const [before, now] = [from, windowNow()];
      from = now;
      setAnswers((given) => rescaled(given, before, now));
      setScreen(now);
      setAt(null);
    };
    window.addEventListener("resize", onSize);
    return () => window.removeEventListener("resize", onSize);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another try lights the same ones again
  useEffect(() => {
    const next = JSON.parse(asked) as Question | null;
    if (next === null) return undefined;
    let isOver = false;
    const [from, to] = next.ask === "led" ? [next.led, next.led + 1] : [next.from, next.to];
    void lightOnScreenStrip(from, to).then(({ code }) => {
      if (isOver) return;
      setLit(next);
      setUnlit(code === ON_SCREEN_STATUS.STRIP_OFF ? "calibration:screen.off" : code === ON_SCREEN_STATUS.STRIP_DARK ? "calibration:screen.dark" : null);
    });
    return () => {
      isOver = true;
    };
  }, [asked, tries]);

  const isAsked = question !== null && JSON.stringify(lit) === asked;
  const answer = (place: number | null) => {
    if (question === null || !isAsked || unlit !== null) return;
    if (place === null && question.ask === "led" && question.led === 0) {
      setUnlit("calibration:screen.dark");
      return;
    }
    const next = [...answers, { question, at: place }];
    if (nextQuestion(next, leds, screen) !== null) {
      setAnswers(next);
      setDoesNotFit(false);
      return;
    }
    const found = layoutOf(next, leds, screen);
    if (found === null) setDoesNotFit(true);
    else void closeOnScreen({ stripId, ...found });
  };
  const back = () => {
    setAnswers(answers.slice(0, -1));
    setDoesNotFit(false);
  };

  // On the window: a button that goes, or is disabled, takes the focus with it.
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const isOnButton = event.target instanceof Element && event.target.closest("button") !== null;
    if (event.key === "Escape") void closeOnScreen();
    else if (event.key === "Backspace" && answers.length > 0) back();
    else if (event.key === "Enter" && at !== null && !isOnButton) answer(at);
    else if (event.key.startsWith("Arrow")) {
      event.preventDefault();
      const way = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
      setAt((at ?? 0) + way * (event.shiftKey ? FINE_PX : STEP_PX));
    }
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  const touched = useRef(0);
  const follow = useCallback(
    (event: PointerEvent) => {
      setAt(edgeAt({ x: event.clientX, y: event.clientY }, screen));
      const now = performance.now();
      if (now - touched.current < STILL_THERE_MS) return;
      touched.current = now;
      void touchOnScreen();
    },
    [screen],
  );

  const mark = at === null ? null : placeOf(at, screen);
  const line = routeOf(answers, screen);

  return (
    <div
      className={styles.window}
      role="application"
      aria-label={t("calibration:screen.title")}
      onPointerMove={follow}
      onPointerDown={(event) => {
        if (event.button !== 0 || cardRef.current?.contains(event.target as Node)) return;
        answer(edgeAt({ x: event.clientX, y: event.clientY }, screen));
      }}
      data-testid="strip-on-screen"
    >
      <svg className={styles.drawing} aria-hidden="true">
        {line.length > 1 && <polyline className={styles.route} points={line.map(({ x, y }) => `${x},${y}`).join(" ")} />}
        {answers.map(({ at: place }, i) => {
          if (place === null) return null;
          const { x, y } = placeOf(place, screen);
          return <circle key={i} className={styles.pressed} data-first={i === 0 || undefined} cx={x} cy={y} r={i === 0 ? 11 : 7} />;
        })}
        {mark && isAsked && unlit === null && <circle className={styles.mark} cx={mark.x} cy={mark.y} r={16} />}
      </svg>
      <div ref={cardRef} className={styles.card}>
        <p className={styles.question} role="status" data-testid="strip-on-screen-question">
          {unlit !== null ? t(unlit) : question && t(wordsOf(question))}
        </p>
        <p className={styles.trouble} role="alert">
          {doesNotFit && t("calibration:screen.again")}
        </p>
        <div className={styles.row}>
          <button type="button" className={styles.button} disabled={answers.length === 0} onClick={back}>
            {t("calibration:screen.back")}
          </button>
          {unlit !== null ? (
            <button type="button" className={styles.button} onClick={() => setTries(tries + 1)} data-testid="strip-on-screen-retry">
              {t("calibration:screen.retry")}
            </button>
          ) : (
            question &&
            question.ask !== "end" &&
            (question.ask === "led" || question.side === 0) && (
              <button type="button" className={styles.button} onClick={() => answer(null)} data-testid="strip-on-screen-none">
                {t(question.ask === "led" ? "calibration:screen.notLit" : "calibration:screen.noGap")}
              </button>
            )
          )}
          <button type="button" className={styles.button} onClick={() => void closeOnScreen()}>
            {t("calibration:screen.leave")}
          </button>
        </div>
      </div>
    </div>
  );
}
