import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { deviceRailEntries, shortPortName } from "@/features/device/model/deviceRail";
import type { AddProblem } from "@/features/device/state/addLight";
import type { LightAdding } from "@/features/device/state/useLightAdding";
import { stripName } from "@/features/device/ui/deviceRailRows";
import type { DevicePort } from "@/features/device/types";
import { useSerialPorts } from "@/features/device/useSerialPorts";
import { sameBridgeId } from "@/features/hue/model/bridgeIdentity";
import type { UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";
import { portOf } from "@/features/lights/model/stripRows";
import { sameRows, useFoundLights, useLightRows } from "@/features/lights/state/lightsStore";
import type { UsbBoard } from "@/shared/contracts/device";
import { HUE_CREDENTIAL_STATUS, HUE_RUNTIME_STATES, type HueBridgeSummary } from "@/shared/contracts/hue";
import { FIND_LIGHT_STATUS, LIGHT_BRAND, type FoundLight, type LightId, type LightRow } from "@/shared/contracts/lights";
import { cx } from "@/shared/lib/cx";
import { useStableCallback } from "@/shared/lib/useStableCallback";
import { RowButton, RowNote } from "@/shared/ui/SettingRow/SettingRow";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";

import { holdsKeyOf } from "../model/bridgePairing";
import {
  arrivalKeys,
  arrivalsAfter,
  foundRowsOf,
  givesWay,
  inOrder,
  nextRow,
  rowName,
  rowPlace,
  type Arrivals,
  type FoundRow,
} from "../model/foundRows";
import { useHueSetup } from "../state/useHueSetup";
import { useNetworkSearch } from "../state/useNetworkSearch";
import styles from "./AddLight.module.css";
import { BridgeButton } from "./BridgeButton";
import { BridgeDrawing, CableDrawing, RowMark, StripDrawing, UsbMark } from "./drawings";
import { FoundRowItem } from "./FoundRowItem";
import { HueLit } from "./HueLit";
import { HueRooms } from "./HueRooms";
import { NotInList } from "./NotInList";
import type { Question } from "./RowQuestion";

interface AddLightProps {
  isActive: boolean;
  title: string;
  /** The first start, in the middle of the page: larger, and with a way past it. */
  isStart?: boolean;
  hue: UseHueOnboardingResult;
  adding: LightAdding;
  /** The light that is given another device; without one, what is found becomes a light of its own. */
  into?: LightId;
  /** Back to the light, which keeps the device it has. */
  onCancel?: () => void;
  /** The bridge is paired already and has its area: its page is next. */
  onOpenHue: () => void;
  /** A Hue room is lit, and what was guessed about it is settled. */
  onHueDone: () => void;
  onOpenRoom?: () => void;
  /** A step is on that the page may not be taken from under. */
  onInHand?: (inHand: boolean) => void;
  /** Said under the heading. */
  children?: ReactNode;
}

type Step = { at: "list" | "rooms" | "lit" } | { at: "notInList"; since: readonly string[] } | { at: "bridge"; bridge: HueBridgeSummary };

const LIST: Step = { at: "list" };
const everyRow = (rows: readonly LightRow[] | null) => rows;
const NO_LIGHTS: readonly LightRow[] = [];
/** What the light has instead of the device it is asked about. */
const LACKS = { usb: "setup:same.usb", wled: "setup:same.wled", noController: "setup:same.noController" } as const;
const NOT_TOGETHER = { usbOrWled: "setup:goesOff.usbOrWled", oneWled: "setup:goesOff.oneWled" } as const;
/** What any cable is to the lights that are on, before it has said what it runs. */
const A_CABLE = { brands: [LIGHT_BRAND.LUMASYNC, LIGHT_BRAND.ADALIGHT] };
const NOBODY: readonly string[] = [FIND_LIGHT_STATUS.NO_ANSWER, FIND_LIGHT_STATUS.OTHER_DEVICE];

/**
 * The one list of what a light can be made of, each with one button: at the first start, for one more light, and
 * for a strip that is given another device. See docs/architecture/ui-and-shell.md, "One list adds every light".
 */
export function AddLight({
  isActive,
  title,
  isStart = false,
  hue,
  adding,
  into,
  onCancel,
  onOpenHue,
  onHueDone,
  onOpenRoom,
  onInHand,
  children,
}: AddLightProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const lights = useLightRows(everyRow, sameRows) ?? NO_LIGHTS;
  const found = useFoundLights();
  const { ports } = useSerialPorts();
  const [step, setStep] = useState<Step>(LIST);
  const isAdding = into === undefined;

  const heldBridgeId = hue.credentials === null ? null : hue.selectedBridgeId;
  /** One that is paired and lights an area. Without an area it is asked about like any other light. */
  const pairedBridgeId = hue.selectedAreaId === null ? null : heldBridgeId;
  const hueSetup = useHueSetup({ hue, nameless: t("hue:areaEdit.nameless"), onLit: () => setStep({ at: "lit" }) });
  const openRooms = (mayTake: boolean, areasKnown = false) => {
    setStep({ at: "rooms" });
    hueSetup.begin(mayTake, areasKnown);
  };
  const search = useNetworkSearch({
    active: isActive && (step.at === "list" || step.at === "notInList"),
    hue: isAdding ? hue : null,
    knowsNetwork: lights.some(({ brand }) => brand === LIGHT_BRAND.WLED || brand === LIGHT_BRAND.HUE),
  });

  const there = foundRowsOf(found, isAdding ? hue.bridges : [], pairedBridgeId);
  const seen = arrivalKeys(found, isAdding ? hue.bridges : []);
  const [arrivals, setArrivals] = useState<Arrivals>(() => arrivalsAfter(null, seen));
  const now = arrivalsAfter(arrivals, seen);
  if (now !== arrivals) setArrivals(now);
  const rows = inOrder(there, now);

  // Another row of the rail: a bridge that answers now lights nothing on a page nobody sees.
  const leaveRooms = useStableCallback(() => {
    if (step.at !== "rooms" || hueSetup.editor.busy !== null) return;
    hueSetup.leave();
    setStep(LIST);
  });
  useEffect(() => {
    if (!isActive) leaveRooms();
  }, [isActive, leaveRooms]);

  const inHand = step.at === "bridge" || step.at === "rooms" || step.at === "lit" || adding.busy !== null;
  useEffect(() => onInHand?.(inHand), [inHand, onInHand]);

  // The button that was pressed went with the step before, and focus with it.
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const seenStep = useRef(step.at);
  useEffect(() => {
    if (seenStep.current === step.at) return;
    seenStep.current = step.at;
    headingRef.current?.focus();
  }, [step.at]);

  const nameOf = (id: LightId): string => {
    const entry = deviceRailEntries({ lights, found: [], bridge: null }).find((each) => each.id === `strip:${id}`);
    return entry?.kind === "strip" ? stripName(entry, t) : "";
  };

  const openBridge = (bridge: HueBridgeSummary) => {
    setStep({ at: "bridge", bridge });
    void hue.pair(bridge.id);
  };
  const isHueRunning =
    hue.runtimeStatus !== null && hue.runtimeStatus.state !== HUE_RUNTIME_STATES.IDLE && hue.runtimeStatus.state !== HUE_RUNTIME_STATES.FAILED;
  /** Another bridge takes the place of the one in use, which this page could not stop. */
  const isBridgeHeld = pairedBridgeId !== null && isHueRunning;

  const take = (row: FoundRow) => {
    if (row.kind === "bridge" && holdsKeyOf(hue, row.bridge)) openRooms(true);
    else if (row.kind === "bridge") openBridge(row.bridge);
    else void (into === undefined ? adding.add(row.key) : adding.move(into, row.key));
  };

  const no = { label: t("device:strip.firmware.cancel"), testId: "found-no", onAnswer: () => {} };
  /** The lights that go off as `found` becomes a light, or is given to `light`. */
  const goesOff = (found: Pick<FoundLight, "brands">, light: LightId | undefined, onAnswer: () => void): Question | null => {
    const gone = givesWay(found, lights, light);
    if (gone === null) return null;
    const [first] = gone.ids;
    return {
      text: gone.ids.length === 1 && first !== undefined ? t("setup:goesOff.one", { name: nameOf(first) }) : t("setup:goesOff.several"),
      why: t(NOT_TOGETHER[gone.why]),
      answers: [no, { label: t("setup:goesOff.yes"), testId: "found-yes", onAnswer }],
    };
  };
  const questionOf = (row: FoundRow): Question | null => {
    if (row.kind === "bridge") {
      if (pairedBridgeId === null) return null;
      return {
        text: t("setup:replaceBridge.question"),
        why: t("setup:replaceBridge.why"),
        answers: [no, { label: t("setup:replaceBridge.yes"), testId: "found-yes", onAnswer: () => take(row) }],
      };
    }
    const missing = isAdding ? lights.find(({ id }) => id === row.found.maybeLightId) : undefined;
    if (missing !== undefined) {
      const { brand, id } = missing;
      const asNew = () => take(row);
      const asThis = () => void adding.move(id, row.key);
      const isNew = { label: t("setup:same.no"), testId: "found-new", onAnswer: asNew, next: goesOff(row.found, undefined, asNew) };
      const isSame = { label: t("setup:same.yes"), testId: "found-same", onAnswer: asThis, next: goesOff(row.found, id, asThis) };
      const kind = brand === null ? "noController" : brand === LIGHT_BRAND.WLED ? "wled" : "usb";
      return {
        text: t("setup:same.question", { name: nameOf(id) }),
        why: t(LACKS[kind]),
        answers: [no, isNew, isSame],
      };
    }
    return goesOff(row.found, into, () => take(row));
  };

  const next = rows.length === 1 && !isAdding ? rows[0]!.key : nextRow(rows, now, (key) => adding.problems[key] !== undefined);
  const problemOf = (key: string): AddProblem | null => adding.problems[key] ?? null;
  const item = (row: FoundRow) => {
    const isBridge = row.kind === "bridge";
    const isHeld = isBridge && isBridgeHeld;
    return (
      <FoundRowItem
        key={row.key}
        rowKey={row.key}
        mark={<RowMark row={row} />}
        name={rowName(row, t)}
        place={isHeld ? t("setup:replaceBridge.running") : rowPlace(row, rows, now, t)}
        does={row.kind === "bridge" && !holdsKeyOf(hue, row.bridge) ? "connect" : isAdding ? "light" : "give"}
        isNext={row.key === next}
        isBusy={adding.busy === row.key}
        isBlocked={adding.busy !== null || isHeld}
        problem={problemOf(row.key)}
        question={questionOf(row)}
        onPress={() => take(row)}
      />
    );
  };

  // Only a USB device can be told from a port of the computer's own, and only one can be a strip's controller.
  const unknown = ports.flatMap((port) => {
    const board = port.isSupported ? null : boardOf(port);
    return board === null ? [] : [{ key: `usb:${port.portName}`, port, board }];
  });
  const unknownItem = ({ key, port, board }: (typeof unknown)[number]) => {
    // A strip that is on this port already, with another board: the yes is for that strip.
    const on = into ?? lights.find((light) => portOf(light) === port.portName)?.id;
    const open = () => void (on === undefined ? adding.add(key, board) : adding.move(on, key, board));
    return (
      <FoundRowItem
        key={key}
        rowKey={key}
        mark={<UsbMark />}
        name={t("setup:unknown.title")}
        place={[port.product, shortPortName(port.portName)].filter(Boolean).join(" · ")}
        does="try"
        isNext={false}
        isBusy={adding.busy === key}
        isBlocked={adding.busy !== null}
        problem={problemOf(key)}
        question={{
          text: t("setup:unknown.question"),
          why: t("setup:unknown.why"),
          answers: [no, { label: t("setup:unknown.yes"), testId: "found-yes", onAnswer: open, next: goesOff(A_CABLE, on, open) }],
        }}
        onPress={open}
      />
    );
  };

  /** WLED first, which says at once that it is something else; then whether a bridge is there. */
  const askAddress = async (address: string): Promise<string | null> => {
    const outcome = await adding.addAt(address, into ?? null, (each) => givesWay(each, lights, into) !== null);
    if (outcome === null) return null;
    if (outcome.kind !== "problem") {
      // What was found has a row now, whose press asks what is to be asked.
      setStep(LIST);
      return null;
    }
    const { message, code } = outcome.problem;
    if (!NOBODY.includes(code)) return t(message);
    const bridge = isAdding ? await hue.submitManualIp(address) : null;
    if (bridge === null) return t("setup:address.nobody");
    if (heldBridgeId !== null && sameBridgeId(heldBridgeId, bridge.id)) {
      if (pairedBridgeId === null) openRooms(true);
      else onOpenHue();
      return null;
    }
    if (pairedBridgeId !== null) {
      // The paired one comes back, and the other has a row now, which asks before it takes its place.
      hue.selectBridge(null);
      setStep(LIST);
      return null;
    }
    openBridge(bridge);
    return null;
  };

  const paired = () => {
    if (hue.selectedAreaId === null) {
      openRooms(true, hue.areasRead);
      return;
    }
    // The same bridge paired anew has its area.
    setStep(LIST);
    if (isActive) onOpenHue();
  };
  const goBack = () => {
    if (step.at === "bridge") {
      // Paired by now, so there is nothing to go back from.
      if (holdsKeyOf(hue, step.bridge)) {
        paired();
        return;
      }
      // The key that was held before the run comes back with it.
      hue.selectBridge(null);
    }
    if (step.at === "rooms") {
      // A room that was pressed is on its way.
      if (hueSetup.editor.busy !== null) return;
      hueSetup.leave();
    }
    // From the rooms back to what is lit, while there is something.
    setStep(step.at === "rooms" && hue.selectedAreaId !== null ? { at: "lit" } : LIST);
  };

  const isSearching = isActive && !search.waits && search.trouble === null;
  const named = [
    ...rows.map((row) => ({ key: row.key, name: rowName(row, t) })),
    ...unknown.map(({ key }) => ({ key, name: t("setup:unknown.title") })),
  ];
  const failed = named.map(({ key, name }) => ({ name, problem: problemOf(key) })).find(({ problem }) => problem !== null);
  let body: ReactNode;
  if (step.at === "bridge") {
    body = <BridgeButton hue={hue} bridge={step.bridge} onPaired={paired} onGone={() => setStep(LIST)} />;
  } else if (step.at === "rooms") {
    body = <HueRooms setup={hueSetup} needsKey={hue.credentialState === HUE_CREDENTIAL_STATUS.NEEDS_REPAIR} onPair={() => hue.selectedBridge && openBridge(hue.selectedBridge)} />;
  } else if (step.at === "lit") {
    body = (
      <HueLit
        hue={hue}
        setup={hueSetup}
        isFirst={isStart}
        onChange={() => openRooms(false)}
        onDone={() => {
          setStep(LIST);
          onHueDone();
        }}
      />
    );
  } else if (step.at === "notInList") {
    const came = rows.filter(({ key }) => !step.since.includes(key));
    body = (
      <NotInList onAsk={askAddress} isBlocked={adding.busy !== null}>
        {came.length > 0 ? <ul className={styles.rows}>{came.map(item)}</ul> : null}
        {unknown.length > 0 ? (
          <ul className={styles.rows} data-testid="unknown-usb">
            {unknown.map(unknownItem)}
          </ul>
        ) : null}
      </NotInList>
    );
  } else {
    body = (
      <>
        {rows.length > 0 ? <ul className={styles.rows}>{rows.map(item)}</ul> : null}
        {search.waits ? <AskNetwork onBegin={search.begin} /> : null}
        {rows.length === 0 && !search.isFirstRound ? <Missing withNetwork={!search.waits} withBridge={isAdding} /> : null}
        {search.trouble !== null && !search.isFirstRound ? (
          <div className={styles.trouble} data-testid="search-trouble">
            <RowNote tone="status">{t(search.trouble === "failed" ? "setup:search.failed" : "setup:search.unsupported")}</RowNote>
            {search.trouble === "failed" ? (
              <RowButton onClick={search.again} data-testid="search-again">
                {t("setup:search.again")}
              </RowButton>
            ) : null}
          </div>
        ) : null}
        <button
          type="button"
          className={styles.link}
          onClick={() => {
            setStep({ at: "notInList", since: rows.map(({ key }) => key) });
            // Behind a press, so Philips' server may be asked too.
            if (isAdding) void hue.discover();
          }}
          data-testid="not-in-list"
        >
          {t("setup:notInList.open")} <span aria-hidden="true">›</span>
        </button>
      </>
    );
  }
  const heading = {
    list: title,
    notInList: t("setup:notInList.title"),
    bridge: t("setup:bridge.title"),
    rooms: t(hueSetup.choices.some(({ kind }) => kind === "area") ? "setup:rooms.whichOne" : "setup:rooms.which"),
    lit: t("setup:bridge.title"),
  }[step.at];

  return (
    <section
      className={cx(isStart ? styles.start : pageStyles.page)}
      hidden={!isActive}
      aria-labelledby={headingId}
      data-testid="add-light"
      data-step={step.at}
    >
      <div key={step.at} className={styles.step}>
        <div className={styles.head}>
          {step.at === "list" || step.at === "lit" ? null : (
            <button type="button" className={styles.back} aria-label={t("setup:back")} onClick={goBack} data-testid="add-light-back">
              ‹
            </button>
          )}
          <h1 ref={headingRef} id={headingId} tabIndex={-1} className={styles.title}>
            {heading}
          </h1>
          {step.at === "list" && isSearching ? <Dots isMoving={search.isFirstRound} /> : null}
          {step.at === "list" && onCancel ? (
            <RowButton className={styles.cancel} onClick={onCancel} data-testid="add-light-cancel">
              {t("device:strip.firmware.cancel")}
            </RowButton>
          ) : null}
        </div>
        {step.at === "list" ? children : null}
        {body}
      </div>
      <p className="sr-only" role="status" data-testid="add-light-says">
        {failed?.problem ? `${failed.name}: ${t(failed.problem.word)}` : isSearching && search.isFirstRound ? t("setup:searching") : ""}
      </p>
      {onOpenRoom && step.at === "list" ? (
        <button type="button" className={cx(styles.link, styles.foot)} onClick={onOpenRoom} data-testid="no-lights-room">
          {t("setup:noLights")} <span aria-hidden="true">›</span>
        </button>
      ) : null}
    </section>
  );
}

function boardOf({ vid, pid, serialNumber }: DevicePort): UsbBoard | null {
  return vid === undefined || pid === undefined || vid === 0 ? null : { vid, pid, serialNumber: serialNumber ?? null };
}

/** The search goes on; the first round, which is waited for, moves. */
function Dots({ isMoving }: { isMoving: boolean }) {
  return (
    <span className={styles.dots} data-moving={isMoving || undefined} aria-hidden="true" data-testid="search-dots">
      <i />
      <i />
      <i />
    </span>
  );
}

/** macOS asks about the home network, so its question comes after a press that says what it is for. */
function AskNetwork({ onBegin }: { onBegin: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={styles.row}>
      <span className={styles.text}>
        <span className={styles.name}>{t("setup:askNetwork.title")}</span>
        <span className={styles.place}>{t("setup:askNetwork.what")}</span>
      </span>
      <RowButton primary onClick={onBegin} data-testid="ask-network">
        {t("setup:address.ask")}
      </RowButton>
    </div>
  );
}

/** Nothing is there: what has to be done for it to turn up. No rows, since there is nothing to press. */
function Missing({ withNetwork, withBridge }: { withNetwork: boolean; withBridge: boolean }) {
  const { t } = useTranslation();
  const hints = [
    { key: "usb", drawing: <CableDrawing />, title: t("setup:missing.usb.title"), text: t("setup:missing.usb.text"), isShown: true },
    { key: "hue", drawing: <BridgeDrawing />, title: t("setup:missing.hue"), text: t("setup:missing.sameNetwork"), isShown: withNetwork && withBridge },
    { key: "wled", drawing: <StripDrawing />, title: t("setup:missing.wled"), text: t("setup:missing.sameNetwork"), isShown: withNetwork },
  ];
  return (
    <ul className={styles.missing} data-testid="nothing-found">
      {hints
        .filter(({ isShown }) => isShown)
        .map(({ key, drawing, title, text }) => (
          <li key={key}>
            <span className={styles.drawing}>{drawing}</span>
            <span className={styles.text}>
              <span className={styles.name}>{title}</span>
              <span className={styles.place}>{text}</span>
            </span>
          </li>
        ))}
    </ul>
  );
}
