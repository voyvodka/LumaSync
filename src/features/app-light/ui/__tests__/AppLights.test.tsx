import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppLightsSnapshot, OpenAppList, StoredAppRule } from "@/shared/contracts/appLight";
import type { LightingOutcome } from "@/shared/contracts/lightingRuntime";
import type { StoredScene } from "@/shared/contracts/scenes";
import type { ShellState } from "@/shared/contracts/shell";
import { isWorkUnfinished } from "@/shared/lib/unfinishedWork";

const api = vi.hoisted(() => ({
  list: vi.fn<() => Promise<OpenAppList>>(),
  tell: null as ((snapshot: AppLightsSnapshot) => void) | null,
}));
const disk: { state: Partial<ShellState>; fails: boolean } = { state: {}, fails: false };

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => [key, ...Object.values(values ?? {})].join(" "),
    i18n: { language: "en" },
  }),
}));
vi.mock("../../appLightApi", () => ({
  listOpenApps: () => api.list(),
  getAppLights: () => Promise.resolve({ revision: 0, on: null, refused: null }),
}));
vi.mock("../../appLightEventsApi", () => ({
  listenAppLightsChanged: (handler: (snapshot: AppLightsSnapshot) => void) => {
    api.tell = handler;
    return Promise.resolve(() => {});
  },
}));
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: () => Promise.resolve(disk.state),
    save: () => Promise.resolve(),
    update: async (fn: (state: Partial<ShellState>) => Partial<ShellState> | null) => {
      if (disk.fails) throw new Error("SHELL_STATE_WRITE_FAILED");
      disk.state = { ...disk.state, ...fn(structuredClone(disk.state)) };
      return disk.state;
    },
    onSaved: () => () => {},
  },
}));

import { __resetScenesForTests } from "@/features/scenes/state/scenesStore";

import { __resetAppRulesForTests, hydrateAppRules } from "../../state/appRulesStore";
import { __resetAppSupportForTests } from "../AddApp";
import { AppLights } from "../AppLights";

const campfire: StoredScene = { id: "s", name: "Campfire", kind: "solid", solid: { r: 1, g: 2, b: 3, brightness: 1 } };
const newer = { id: "n", name: "Karaoke", kind: "karaoke" } as unknown as StoredScene;
const game: StoredAppRule = { id: "game", match: { file: "game.exe", folder: "Game" }, name: "Game", sceneId: "s" };
const player: StoredAppRule = { id: "player", match: { appId: "Vendor.Player" }, name: "Player", kind: "off" };
const OPEN: OpenAppList = {
  supported: true,
  apps: [
    { match: { file: "GAME.exe", folder: "game" }, name: "Game" },
    { match: { appId: "Vendor.Browser" }, name: "Browser" },
  ],
};

let revision = 0;
const says = (said: Omit<AppLightsSnapshot, "revision">) => act(() => api.tell?.({ revision: ++revision, ...said }));
const refusal = (why: Partial<LightingOutcome["outcome"]> = {}, code: LightingOutcome["status"]["code"] = "OUTPUTS_REFUSED"): LightingOutcome => ({
  requestId: 0,
  origin: "boot",
  kind: "solid",
  status: { code, message: "", details: null },
  outcome: {
    hueStartCode: null,
    hueLeftOut: null,
    hueNotStarted: null,
    applyStatus: null,
    stopFailed: [],
    droppedTargets: [],
    modeEnded: false,
    wledAdvisory: null,
    ...why,
  },
});

async function open(state: Partial<ShellState> = {}, scenes = [campfire, newer]) {
  disk.state = { scenes, ...state };
  __resetScenesForTests(scenes);
  hydrateAppRules(disk.state);
  const view = render(<AppLights />);
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
  return view;
}

const press = async (testId: string) => {
  fireEvent.click(screen.getByTestId(testId));
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
};
const listed = () => (disk.state.appRules ?? []).map(({ id }) => id);

beforeEach(() => {
  api.list.mockReset().mockResolvedValue(OPEN);
  disk.fails = false;
});
afterEach(() => {
  cleanup();
  __resetAppRulesForTests();
  __resetScenesForTests();
  __resetAppSupportForTests();
  vi.restoreAllMocks();
});

describe("the apps with a light", () => {
  it("adds one of the apps open now, with Ambilight, and takes the focus to its light", async () => {
    await open({ appRules: [game] });
    await press("app-add");
    // The listed one is not offered again.
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Browser"]);
    fireEvent.click(screen.getByRole("option", { name: "Browser" }));
    await waitFor(() => expect(listed()).toHaveLength(2));
    const added = disk.state.appRules![1]!;
    expect(added).toMatchObject({ name: "Browser", match: { appId: "Vendor.Browser" }, kind: "ambilight" });
    await waitFor(() => expect(screen.getByTestId(`app-light-${added.id}`)).toHaveFocus());
  });

  it("asks for the open apps at each press, since the game is opened in between", async () => {
    await open();
    api.list.mockResolvedValue({ supported: true, apps: [] });
    await press("app-add");
    expect(screen.getByText("settings:apps.noneToAdd")).toBeInTheDocument();
    await press("app-add");
    api.list.mockResolvedValue(OPEN);
    await press("app-add");
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });

  // The user goes to open the game and comes back by the tray icon.
  it("is the page the tray icon brings back, not compact, for as long as it is open", async () => {
    const view = await open();
    expect(isWorkUnfinished()).toBe(true);
    view.unmount();
    expect(isWorkUnfinished()).toBe(false);
  });

  it("says when the open apps cannot be listed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await open();
    api.list.mockRejectedValue(new Error("no"));
    await press("app-add");
    expect(screen.getByText("settings:apps.readFailed")).toBeInTheDocument();
  });

  it("offers Ambilight, the user's scenes and no light, and keeps the one that is picked", async () => {
    await open({ appRules: [game] });
    const light = screen.getByTestId("app-light-game");
    expect(light).toHaveAccessibleName("settings:apps.lightIs Game Campfire");
    fireEvent.click(light);
    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "common:mode.options.ambilight",
      "Campfire",
      "Karaokelights:scenes.unavailableShort",
      "settings:apps.off",
    ]);
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    expect(options[2]).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(options[3]!);
    await waitFor(() => expect(disk.state.appRules).toEqual([{ id: "game", match: game.match, name: "Game", kind: "off" }]));
  });

  it("removes one without a question and puts it back where it stood", async () => {
    await open({ appRules: [game, player] });
    await press("app-remove-game");
    expect(listed()).toEqual(["player"]);
    await waitFor(() => expect(screen.getByTestId("app-undo")).toHaveFocus());
    expect(screen.getByText("settings:apps.removed Game")).toBeInTheDocument();
    await press("app-undo");
    expect(disk.state.appRules).toEqual([game, player]);
    expect(screen.queryByTestId("app-undo")).toBeNull();
  });

  it("takes the undo key while the line offers it, and not after another change", async () => {
    await open({ appRules: [game, player] });
    await press("app-remove-player");
    fireEvent.keyDown(document.body, { key: "z", code: "KeyZ", ctrlKey: true });
    await waitFor(() => expect(listed()).toEqual(["game", "player"]));

    await press("app-remove-player");
    fireEvent.click(screen.getByTestId("app-light-game"));
    fireEvent.click(screen.getByRole("option", { name: "settings:apps.off" }));
    await waitFor(() => expect(screen.queryByTestId("app-undo")).toBeNull());
    fireEvent.keyDown(document.body, { key: "z", code: "KeyZ", ctrlKey: true });
    await act(async () => {});
    expect(listed()).toEqual(["game"]);
  });

  it("says that a change was not saved, with the list as it was", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await open({ appRules: [game] });
    disk.fails = true;
    await press("app-remove-game");
    expect(screen.getByTestId("apps-save-failed")).toBeInTheDocument();
    expect(screen.queryByTestId("app-undo")).toBeNull();
    expect(screen.getByTestId("app-game")).toBeInTheDocument();
  });
});

describe("what a row says", () => {
  it("is that its light is on, and nothing once it ended", async () => {
    await open({ appRules: [game, player] });
    says({ on: "game", refused: null });
    expect(within(screen.getByTestId("app-game")).getByText("settings:apps.on")).toBeInTheDocument();
    expect(within(screen.getByTestId("app-player")).queryByText("settings:apps.on")).toBeNull();
    says({ on: null, refused: null });
    expect(screen.queryByText("settings:apps.on")).toBeNull();
  });

  it("is why its light did not start, in the words a choice by hand would have", async () => {
    await open({ appRules: [game, player] });
    says({ on: null, refused: { row: "game", why: refusal({ hueNotStarted: "inUse" }) } });
    expect(screen.getByTestId("app-refused-game")).toHaveTextContent("shell:notices.messages.hueNotStarted.inUse");
    expect(screen.queryByTestId("app-refused-player")).toBeNull();
    // Nothing named: "what was running" and "the lights are off" would both be guesses here.
    says({ on: null, refused: { row: "player", why: refusal({}, "OUTPUTS_START_FAILED") } });
    expect(screen.getByTestId("app-refused-player")).toHaveTextContent("settings:apps.notStarted");
  });

  it("is that every output is off, not that a light is missing", async () => {
    await open({ appRules: [game] });
    const why = refusal();
    why.status.details = "NO_OUTPUT_ON";
    says({ on: null, refused: { row: "game", why } });
    expect(screen.getByTestId("app-refused-game")).toHaveTextContent("settings:apps.noOutputOn");
  });

  it("is that its scene is gone or a newer build's, and asks for another light", async () => {
    await open({ appRules: [{ ...game, sceneId: "gone" }, { ...player, kind: undefined, sceneId: "n" } as unknown as StoredAppRule] });
    const [gone, late] = [screen.getByTestId("app-game"), screen.getByTestId("app-player")];
    expect(within(gone).getByText("settings:apps.sceneGone")).toBeInTheDocument();
    expect(within(gone).getByText("settings:apps.pick")).toBeInTheDocument();
    expect(within(late).getByText("lights:state.needsUpdate")).toBeInTheDocument();
    // Rust refused it as well, and the word above has said it.
    says({ on: null, refused: { row: "player", why: refusal() } });
    expect(screen.queryByTestId("app-refused-player")).toBeNull();
  });
});

describe("the row for other full-screen apps", () => {
  it("changes nothing at first, and can be set back to that", async () => {
    await open();
    expect(screen.getByTestId("app-light-fullScreen")).toHaveTextContent("settings:apps.othersNone");
    expect(screen.queryByTestId("app-remove-fullScreen")).toBeNull();
    fireEvent.click(screen.getByTestId("app-light-fullScreen"));
    fireEvent.click(screen.getByRole("option", { name: "Campfire" }));
    await waitFor(() => expect(disk.state.fullScreenRule).toEqual({ sceneId: "s" }));
    fireEvent.click(screen.getByTestId("app-light-fullScreen"));
    fireEvent.click(screen.getAllByRole("option")[0]!);
    await waitFor(() => expect(disk.state.fullScreenRule).toBeUndefined());
  });
});

describe("where the system does not say which app is in front", () => {
  it("has one line in place of what would do nothing", async () => {
    api.list.mockResolvedValue({ supported: false, apps: [] });
    await open();
    expect(screen.getByTestId("apps-unsupported")).toBeInTheDocument();
    expect(screen.queryByTestId("app-add")).toBeNull();
    expect(screen.queryByTestId("app-light-fullScreen")).toBeNull();
  });

  it("still lets go of what was listed under another desktop", async () => {
    api.list.mockResolvedValue({ supported: false, apps: [] });
    await open({ appRules: [game] });
    await press("app-remove-game");
    expect(listed()).toEqual([]);
  });
});
