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
import { needsPlace } from "@/features/lights/model/lightState";
import { isStripRow, portOf } from "@/features/lights/model/stripRows";
import { showFirewallSettings } from "@/features/lights/state/lightCommands";
import { sameRows, useFoundLights, useLightRows } from "@/features/lights/state/lightsStore";
import type { UsbBoard } from "@/shared/contracts/device";
import { HUE_CREDENTIAL_STATUS, HUE_RUNTIME_STATES, type HueBridgeSummary } from "@/shared/contracts/hue";
import { LIGHT_BRAND, type LightId, type LightRow } from "@/shared/contracts/lights";
import { useWindowVisible } from "@/features/shell/windowVisibility";
import { cx } from "@/shared/lib/cx";
import { useLateFlag } from "@/shared/lib/useHeldFlag";
import { useStableCallback } from "@/shared/lib/useStableCallback";
import { BackButton } from "@/shared/ui/BackButton/BackButton";
import { RowButton, RowNote } from "@/shared/ui/SettingRow/SettingRow";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";

import { HELD, LIST, NOBODY, SEARCHES, type Said, type Step } from "../model/addStep";
import { FIREWALL_WISH, infoOf, isOfTile, NO_TILES, permitWishOf, takesAddress, tileName, tilesFor, type BrandTile } from "../model/brandCatalogue";
import { holdsKeyOf } from "../model/bridgePairing";
import {
  arrivalKeys,
  arrivalsAfter,
  fits,
  foundRowsOf,
  givesWay,
  inOrder,
  nextRow,
  rowName,
  rowPlace,
  type Arrivals,
  type FoundRow,
} from "../model/foundRows";
import { useBrandSteps } from "../state/useBrandSteps";
import { useHueSetup } from "../state/useHueSetup";
import { useLightBrands } from "../state/useLightBrands";
import { useNetworkSearch } from "../state/useNetworkSearch";
import styles from "./AddLight.module.css";
import { BrandTiles } from "./BrandTiles";
import { BridgeButton } from "./BridgeButton";
import { DidItLight } from "./DidItLight";
import { BridgeDrawing, CableDrawing, RowMark, StripDrawing, UsbMark } from "./drawings";
import { FoundRowItem } from "./FoundRowItem";
import { HueLit } from "./HueLit";
import { HueRooms } from "./HueRooms";
import { LightDetails } from "./LightDetails";
import { LightParts, type PartRow } from "./LightParts";
import { LitRow } from "./LitRow";
import { NotInList } from "./NotInList";
import { PairLight } from "./PairLight";
import { PermitLight } from "./PermitLight";
import type { Question } from "./RowQuestion";
import { SearchDots } from "./SearchDots";
import { WaitForBrand } from "./WaitForBrand";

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
  /** What was lit here is settled, and the page has nothing left to ask. */
  onDone: () => void;
  onOpenRoom?: () => void;
  /** To the room, for the place of a light that was just added. */
  onShowPlace?: () => void;
  /** A step is on that the page may not be taken from under. */
  onInHand?: (inHand: boolean) => void;
  /** Said under the heading. */
  children?: ReactNode;
}

const everyRow = (rows: readonly LightRow[] | null) => rows;
const NO_LIGHTS: readonly LightRow[] = [];
/** What the light has instead of the device it is asked about. */
const LACKS = { usb: "setup:same.usb", wled: "setup:same.wled", noController: "setup:same.noController" } as const;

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
  onDone,
  onOpenRoom,
  onShowPlace,
  onInHand,
  children,
}: AddLightProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const lights = useLightRows(everyRow, sameRows) ?? NO_LIGHTS;
  const found = useFoundLights();
  const { ports } = useSerialPorts();
  const [step, setStep] = useState<Step>(LIST);
  // They stay in the list with the way to their place, so several can be added one after another.
  const [added, setAdded] = useState<readonly LightId[]>([]);
  const lit = added.flatMap((id) => lights.find((light) => light.id === id && !isStripRow(light)) ?? []);
  const isAdding = into === undefined;
  const receiver = isAdding ? undefined : lights.find(({ id }) => id === into);
  const brands = useLightBrands(isActive && isAdding);
  // Another device for a light is one of its own kind.
  const tiles = isAdding ? tilesFor(brands) : NO_TILES;
  const hasBrands = tiles.first.length > 0;
  // Kept on the way back from a brand that stood there.
  const [allBrands, setAllBrands] = useState(false);
  const hasAddress = receiver === undefined || receiver.brand === null || isStripRow(receiver) || takesAddress(receiver.brand);
  // What comes by itself is lit only under the eyes of whoever waits for it.
  const isSeen = useWindowVisible() && isActive;

  const steps = useBrandSteps({
    into,
    adding,
    setStep,
    asksFirst: (each) => givesWay(each, lights, into) !== null,
    // Behind a press, so Philips' server may be asked too.
    askForBridges: () => void hue.discover(),
    onLit: (id) => setAdded((was) => (was.includes(id) ? was : [...was, id])),
  });

  const heldBridgeId = hue.credentials === null ? null : hue.selectedBridgeId;
  /** One that is paired and lights an area. Without an area it is asked about like any other light. */
  const pairedBridgeId = hue.selectedAreaId === null ? null : heldBridgeId;
  const hueSetup = useHueSetup({ hue, nameless: t("hue:areaEdit.nameless"), onLit: () => setStep({ at: "lit" }) });
  const openRooms = (mayTake: boolean, areasKnown = false) => {
    setStep({ at: "rooms" });
    hueSetup.begin(mayTake, areasKnown);
  };
  const search = useNetworkSearch({
    active: isActive && SEARCHES.includes(step.at),
    hue: isAdding ? hue : null,
    knowsNetwork: lights.some(({ brand }) => brand !== null && infoOf(brand).by === "network"),
  });

  const fitting = receiver === undefined ? found : found.filter((each) => fits(each, receiver));
  const there = foundRowsOf(fitting, isAdding ? hue.bridges : [], pairedBridgeId);
  const seen = arrivalKeys(found, isAdding ? hue.bridges : []);
  const [arrivals, setArrivals] = useState<Arrivals>(() => arrivalsAfter(null, seen));
  // Some come a moment after the round that asked for them.
  const hasLooked = useLateFlag(!search.isFirstRound, 1_500);
  const unlisted = hasLooked ? [] : found.filter(({ address }) => address === "").map(({ foundId }) => foundId);
  const now = arrivalsAfter(arrivals, seen, unlisted);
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

  // At the first start the page goes once there is a light, and one more is to be added from here.
  const inHand = HELD.includes(step.at) || adding.busy !== null || (isStart && lit.length > 0);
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

  const take = (row: FoundRow, said?: Said) => {
    if (row.kind === "bridge" && holdsKeyOf(hue, row.bridge)) openRooms(true);
    else if (row.kind === "bridge") openBridge(row.bridge);
    else if (row.found.needs !== null && (isAdding || row.found.needs !== "zones")) steps.askFor(row.found.needs, row.key, said);
    else void steps.lightIt(row.key, said);
  };

  // Only a USB device can be told from a port of the computer's own, and only one can be a strip's controller.
  const unknown = ports.flatMap((port) => {
    const board = port.isSupported ? null : boardOf(port);
    return board === null ? [] : [{ key: `usb:${port.portName}`, port, board }];
  });
  // What it is for was just said, so macOS may ask about the network now.
  const pick = (tile: BrandTile) => {
    search.begin();
    steps.pick(tile, now.order);
  };
  const no = { label: t("device:strip.firmware.cancel"), testId: "found-no", onAnswer: () => {} };
  /** Before a board is opened that can be somebody's printer. */
  const asksIfStrip = (onAnswer: () => void): Question => ({
    text: t("setup:unknown.question"),
    why: t("setup:unknown.why"),
    answers: [no, { label: t("setup:unknown.yes"), testId: "found-yes", onAnswer }],
  });
  const questionOf = (row: FoundRow, said?: Said): Question | null => {
    if (row.kind === "bridge") {
      if (pairedBridgeId === null) return null;
      return {
        text: t("setup:replaceBridge.question"),
        why: t("setup:replaceBridge.why"),
        answers: [no, { label: t("setup:replaceBridge.yes"), testId: "found-yes", onAnswer: () => take(row) }],
      };
    }
    /** The WLED device that goes off as `row` becomes a light, or is given to `light`. */
    const goesOff = (light: LightId | undefined, onAnswer: () => void): Question | null => {
      const gone = givesWay(row.found, lights, light);
      if (gone === null) return null;
      return {
        text: t("setup:goesOff.one", { name: nameOf(gone) }),
        why: t("setup:goesOff.oneWled"),
        answers: [no, { label: t("setup:goesOff.yes"), testId: "found-yes", onAnswer }],
      };
    };
    const missing = isAdding ? lights.find(({ id }) => id === row.found.maybeLightId) : undefined;
    if (missing !== undefined) {
      const { brand, id } = missing;
      const asNew = () => take(row, said);
      const asThis = () => void adding.move(id, row.key).then((outcome) => steps.follow(outcome, said));
      const isNew = { label: t("setup:same.no"), testId: "found-new", onAnswer: asNew, next: goesOff(undefined, asNew) };
      const isSame = { label: t("setup:same.yes"), testId: "found-same", onAnswer: asThis, next: goesOff(id, asThis) };
      const kind = brand === null ? "noController" : brand === LIGHT_BRAND.WLED ? "wled" : "usb";
      return {
        text: t("setup:same.question", { name: nameOf(id) }),
        why: t(LACKS[kind]),
        answers: [no, isNew, isSame],
      };
    }
    // Another kit's ids are on it, which say no more than that.
    if (unknown.some(({ key }) => key === row.key)) return asksIfStrip(() => take(row, said));
    return goesOff(into, () => take(row));
  };

  const hasFailed = rows.some(({ key }) => adding.problems[key] !== undefined);
  /** One amber button: the place of the last one that was lit, before the next light. */
  const unplaced = onShowPlace === undefined || hasFailed ? undefined : lit.filter(needsPlace).pop()?.id;
  const next = unplaced !== undefined ? null : rows.length === 1 && !isAdding ? rows[0]!.key : nextRow(rows, now, (key) => adding.problems[key] !== undefined);
  const problemOf = (key: string): AddProblem | null => adding.problems[key] ?? null;
  const doesOf = (row: FoundRow) => {
    const isLocked = row.kind === "bridge" ? !holdsKeyOf(hue, row.bridge) : row.found.needs === "pairing";
    return isLocked ? "connect" : isAdding ? "light" : "give";
  };
  const item = (row: FoundRow, said?: Said) => {
    const isBridge = row.kind === "bridge";
    const isHeld = isBridge && isBridgeHeld;
    return (
      <FoundRowItem
        key={row.key}
        rowKey={row.key}
        mark={<RowMark row={row} />}
        name={rowName(row, t)}
        place={isHeld ? t("setup:replaceBridge.running") : rowPlace(row, rows, now, t)}
        does={doesOf(row)}
        isNext={row.key === next}
        isBusy={adding.busy === row.key}
        isBlocked={adding.busy !== null || isHeld}
        problem={problemOf(row.key)}
        question={questionOf(row, said)}
        onPress={() => take(row, said)}
      />
    );
  };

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
        question={asksIfStrip(open)}
        onPress={open}
      />
    );
  };

  /** WLED first, which says at once that it is something else; then whether a bridge is there. */
  const askAddress = async (address: string): Promise<string | null> => {
    // Of a light of another brand only that brand is asked, and with none to choose from WLED alone.
    const brand = receiver?.brand && !fits({ brands: [LIGHT_BRAND.WLED] }, receiver) ? receiver.brand : hasBrands ? undefined : LIGHT_BRAND.WLED;
    const outcome = await adding.addAt(address, into ?? null, { brand, asksFirst: (each) => givesWay(each, lights, into) !== null });
    if (outcome === null) return null;
    if (outcome.kind !== "problem") {
      // What was found has a row now, whose press asks what is to be asked.
      steps.follow(outcome, { brand });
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
    const cameFromBrands = step.at === "brand" || (step.at === "details" && step.foundId === null) || (step.at === "notInList" && hasBrands);
    if (cameFromBrands) setStep({ at: "brands", of: null });
    // From the rooms back to what is lit, while there is something.
    else setStep(step.at === "rooms" && hue.selectedAreaId !== null ? { at: "lit" } : LIST);
  };

  const isSearching = isActive && !search.waits && search.trouble === null;
  const named = [
    ...rows.map((row) => ({ key: row.key, name: rowName(row, t) })),
    ...unknown.map(({ key }) => ({ key, name: t("setup:unknown.title") })),
  ];
  const failed = named.map(({ key, name }) => ({ name, problem: problemOf(key) })).find(({ problem }) => problem !== null);
  const openNotInList = () => {
    setStep({ at: "notInList", since: rows.map(({ key }) => key) });
    // Behind a press, so Philips' server may be asked too.
    if (isAdding) void hue.discover();
  };
  const linkTo = (label: string, onPress: () => void, testId: string) => (
    <button type="button" className={styles.link} onClick={onPress} data-testid={testId}>
      {label} <span aria-hidden="true">›</span>
    </button>
  );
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
          onDone();
        }}
      />
    );
  } else if (step.at === "notInList") {
    const came = rows.filter(({ key }) => !step.since.includes(key));
    // One that has a row already is a strip's only under "USB strip".
    const unlistedBoards = unknown.filter(({ key }) => rows.every((row) => row.key !== key));
    body = (
      <NotInList onAsk={askAddress} isBlocked={adding.busy !== null}>
        {came.length > 0 ? <ul className={styles.rows}>{came.map((row) => item(row))}</ul> : null}
        {unlistedBoards.length > 0 ? (
          <ul className={styles.rows} data-testid="unknown-usb">
            {unlistedBoards.map(unknownItem)}
          </ul>
        ) : null}
      </NotInList>
    );
  } else if (step.at === "brands") {
    const { of } = step;
    body = (
      <>
        <BrandTiles
          tiles={of === null ? tiles : { first: of.tiles, rest: [] }}
          isWhole={allBrands}
          onWhole={() => setAllBrands(true)}
          onPick={(tile) => (of === null ? pick(tile) : steps.pickFor(of.foundId, tile))}
        />
        {of === null ? linkTo(t("setup:address.type"), openNotInList, "brands-address") : null}
      </>
    );
  } else if (step.at === "brand") {
    const { tile, since } = step;
    const said = tile === "usb" || tile === LIGHT_BRAND.HUE || tile === LIGHT_BRAND.WLED ? undefined : { brand: tile };
    const ofTile = rows.filter((row) => isOfTile(row, tile));
    // What came by itself and has nothing to ask needs no press. What was there before may be another one.
    const news = ofTile.filter(({ key }) => !since.includes(key));
    const only = news.length === 1 ? news[0]! : null;
    const came = only?.kind === "light" && questionOf(only, said) === null && problemOf(only.key) === null ? only : null;
    const others = ofTile.filter((row) => row !== came);
    body = (
      <WaitForBrand
        key={tile}
        tile={tile}
        came={isSeen ? (came?.key ?? null) : null}
        isAsked={ofTile.length > 1}
        hasRow={others.length > 0 || (tile === "usb" && unknown.length > 0)}
        hasLooked={tile === "usb" || hasLooked}
        onOther={brands.includes("openrgb") ? (other) => steps.pick(other, now.order) : undefined}
        onCame={() => came && take(came, said)}
        onAddress={
          tile === LIGHT_BRAND.HUE || tile === LIGHT_BRAND.WLED
            ? openNotInList
            : tile !== "usb" && takesAddress(tile)
              ? () => steps.askAddress(tile)
              : undefined
        }
      >
        {others.length > 0 ? <ul className={styles.rows}>{others.map((row) => item(row, said))}</ul> : null}
        {tile === "usb" && unknown.length > 0 ? <ul className={styles.rows}>{unknown.map(unknownItem)}</ul> : null}
      </WaitForBrand>
    );
  } else if (step.at === "pair") {
    const { foundId, said } = step;
    const light = async () => {
      const outcome = await steps.lightIt(foundId, said);
      // Its button was held and that led nowhere: "Connected" would stand there with nothing to press.
      if (outcome === null || outcome.kind === "problem" || (outcome.kind === "needs" && outcome.what === "pairing")) setStep(LIST);
    };
    body = isActive ? <PairLight of={{ foundId }} onPaired={() => void light()} /> : null;
  } else if (step.at === "permit") {
    const { foundId, brand, isFirewall, said } = step;
    body = (
      <PermitLight
        wish={isFirewall ? FIREWALL_WISH : permitWishOf(brand)}
        onOpen={isFirewall ? showFirewallSettings : undefined}
        isBusy={adding.busy !== null}
        onTry={() => void steps.lightIt(foundId, said).then((outcome) => outcome?.kind === "problem" && setStep(LIST))}
      />
    );
  } else if (step.at === "details") {
    const details = step;
    body = (
      <LightDetails
        key={details.brand}
        brand={details.brand}
        lacks={details.lacks}
        typed={details.typed}
        isDark={details.isDark}
        isBusy={adding.busy !== null}
        onSubmit={(typed, settings) => steps.askDetails(details, typed, settings)}
      />
    );
  } else if (step.at === "parts") {
    const parts = rows.filter((row): row is PartRow => row.kind === "light" && step.parts.includes(row.key));
    body = <LightParts parts={parts} isBusy={adding.busy !== null} problemOf={problemOf} onLight={(chosen) => void steps.lightParts(chosen)} />;
  } else if (step.at === "seen") {
    const seen = step;
    body = isActive ? (
      <DidItLight id={seen.id} picture={seen.from?.foundId === null ? "chip" : "cable"} onAnswer={(isLit) => steps.answerSeen(seen, isLit, now.order)} />
    ) : null;
  } else {
    body = (
      <>
        {rows.length + lit.length > 0 ? (
          <ul className={styles.rows}>
            {lit.map((light) => (
              <LitRow key={light.id} light={light} name={nameOf(light.id)} isNext={light.id === unplaced} onShowPlace={onShowPlace} />
            ))}
            {rows.map((row) => item(row))}
          </ul>
        ) : null}
        {search.waits ? <AskNetwork withBrands={hasBrands} onBegin={search.begin} /> : null}
        {rows.length + lit.length === 0 && !search.isFirstRound ? <Missing withNetwork={!search.waits} withBridge={isAdding} /> : null}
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
        {hasAddress ? linkTo(t("setup:notInList.open"), hasBrands ? () => setStep({ at: "brands", of: null }) : openNotInList, "not-in-list") : null}
        {isStart && lit.length > 0 ? (
          <div className={styles.done}>
            <RowButton onClick={onDone} data-testid="add-light-done">
              {t("setup:lit.done")}
            </RowButton>
          </div>
        ) : null}
      </>
    );
  }
  const ofStep = step.at === "brand" ? rows.filter((row) => isOfTile(row, step.tile)).length : 0;
  const heading = {
    list: title,
    notInList: t("setup:notInList.title"),
    bridge: t("setup:bridge.title"),
    rooms: t(hueSetup.choices.some(({ kind }) => kind === "area") ? "setup:rooms.whichOne" : "setup:rooms.which"),
    lit: t("setup:bridge.title"),
    brands: t("setup:brands.title"),
    brand: step.at === "brand" ? (ofStep > 1 ? t("setup:brands.which", { name: tileName(step.tile, t) }) : tileName(step.tile, t)) : "",
    pair: step.at === "pair" ? step.name : "",
    permit: step.at === "permit" ? step.name : "",
    parts: t("setup:parts.title"),
    details: step.at === "details" ? tileName(step.brand, t) : "",
    seen: step.at === "seen" ? tileName(step.brand, t) : "",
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
            <BackButton label={t("setup:back")} onClick={goBack} testId="add-light-back" />
          )}
          <h1 ref={headingRef} id={headingId} tabIndex={-1} className={styles.title}>
            {heading}
          </h1>
          {step.at === "list" && isSearching ? <SearchDots isMoving={search.isFirstRound} /> : null}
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
      {onOpenRoom && step.at === "list" && lit.length === 0 ? (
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

/** macOS asks about the home network, so its question comes after a press that says what it is for. */
function AskNetwork({ withBrands, onBegin }: { withBrands: boolean; onBegin: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={styles.row}>
      <span className={styles.text}>
        <span className={styles.name}>{t("setup:askNetwork.title")}</span>
        <span className={styles.place}>{t(withBrands ? "setup:askNetwork.any" : "setup:askNetwork.what")}</span>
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
