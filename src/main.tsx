// main.tsx — entry point. Bootstrap: resolve language → init i18next → mount
// React. Every window loads this same index.html, branches on
// `getCurrentWindow().label`, and imports only its own root tree — the twin
// overlay and the bar never parse `<App />`. See
// docs/architecture/ui-and-shell.md, "Per-window bundles".

import React, { type ComponentType } from "react";
import ReactDOM from "react-dom/client";
import { error as logError, info as logInfo, warn as logWarn } from "@tauri-apps/plugin-log";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./styles.css";
import { Providers } from "./app/providers";
import { followSavedLanguage, resolveInitialLanguage } from "./features/i18n/languagePolicy";
import { markStartup } from "./shared/lib/startupTiming";
import { initI18n } from "./features/i18n/i18n";
import { shellStore } from "./features/persistence/shellStore";
import { followMotionPreference } from "./features/shell/motionPreference";
import { GlobalErrorBoundaryWithI18n } from "./features/shell/GlobalErrorBoundary";
import { showAtLaunch } from "./features/shell/launchShow";
import { TwinErrorBoundary } from "./features/preview/ui/TwinErrorBoundary";
import {
  LED_CONTROL_POPUP_LABEL_PREFIX,
  LED_PREVIEW_SCENE_LABEL_PREFIX,
  LED_TWIN_OVERLAY_LABEL_PREFIX,
} from "./shared/contracts/preview";

// Mirrors console output into the Rust log sink — see
// docs/architecture/ui-and-shell.md. We wrap the originals (not replace
// them) so DevTools still shows correct source locations.
function bridgeConsoleToTauri() {
  const fmt = (args: unknown[]) =>
    args
      .map((a) => {
        if (typeof a === "string") return a;
        if (a instanceof Error) return `${a.name}: ${a.message}\n${a.stack ?? ""}`;
        try {
          return JSON.stringify(a);
        } catch {
          return String(a);
        }
      })
      .join(" ");

  const originalInfo = console.info.bind(console);
  const originalLog = console.log.bind(console);
  const originalWarn = console.warn.bind(console);
  const originalError = console.error.bind(console);

  // A dead bridge used to be invisible. Report once through the unwrapped
  // console.error so a rejected log invoke cannot recurse.
  let bridgeFailed = false;
  const onBridgeFailure = (err: unknown) => {
    if (bridgeFailed) return;
    bridgeFailed = true;
    originalError("[LumaSync] console→log bridge failed; Rust log sink is missing frontend lines:", err);
  };

  console.info = (...args: unknown[]) => {
    originalInfo(...args);
    void logInfo(fmt(args)).catch(onBridgeFailure);
  };
  console.log = (...args: unknown[]) => {
    originalLog(...args);
    void logInfo(fmt(args)).catch(onBridgeFailure);
  };
  console.warn = (...args: unknown[]) => {
    originalWarn(...args);
    void logWarn(fmt(args)).catch(onBridgeFailure);
  };
  console.error = (...args: unknown[]) => {
    originalError(...args);
    void logError(fmt(args)).catch(onBridgeFailure);
  };
}

bridgeConsoleToTauri();

const WINDOW_KIND = {
  MAIN: "main",
  POPUP: "popup",
  TWIN: "twin",
  SCENE: "scene",
} as const;
type WindowKind = (typeof WINDOW_KIND)[keyof typeof WINDOW_KIND];

function resolveWindowKind(): WindowKind {
  let label = "";
  try {
    label = getCurrentWindow().label;
  } catch (err) {
    console.error("[LumaSync] could not resolve window label; defaulting to main App:", err);
  }
  if (label.startsWith(LED_TWIN_OVERLAY_LABEL_PREFIX)) return WINDOW_KIND.TWIN;
  if (label.startsWith(LED_CONTROL_POPUP_LABEL_PREFIX)) return WINDOW_KIND.POPUP;
  if (label.startsWith(LED_PREVIEW_SCENE_LABEL_PREFIX)) return WINDOW_KIND.SCENE;
  return WINDOW_KIND.MAIN;
}

const windowKind = resolveWindowKind();

// Clear the twin's and the bar's background synchronously, before bootstrap
// runs, so neither flashes the opaque app gradient. See
// docs/architecture/ui-and-shell.md. The scene window, transparent like the
// twin, is painted black instead: the capture must see black, not the app.
function neutralizeBackgroundEarly(kind: WindowKind) {
  if (kind === WINDOW_KIND.MAIN) return;

  const background = kind === WINDOW_KIND.SCENE ? "black" : "transparent";
  document.documentElement.style.background = background;
  // A dark `color-scheme` can hand an unpainted root a dark canvas instead of
  // leaving it clear; the bar's controls are drawn, not native.
  document.documentElement.style.colorScheme = "normal";
  if (document.body) document.body.style.background = background;
  const root = document.getElementById("root");
  if (root) root.style.background = background;
}

neutralizeBackgroundEarly(windowKind);

/**
 * Import only this window's root tree.
 */
async function loadWindowRoot(kind: WindowKind): Promise<ComponentType> {
  switch (kind) {
    case WINDOW_KIND.TWIN: {
      const { LedTwinOverlay } = await import("./features/preview/ui/LedTwinOverlay");
      return function TwinRoot() {
        return <LedTwinOverlay />;
      };
    }
    case WINDOW_KIND.SCENE: {
      // Before the page that draws it, which may fail.
      const { endSceneOnPress } = await import("./features/preview/sceneWayOut");
      endSceneOnPress();
      const { SceneApp } = await import("./features/preview/ui/SceneApp");
      return function SceneRoot() {
        return <SceneApp />;
      };
    }
    case WINDOW_KIND.POPUP: {
      const { PreviewBarApp } = await import("./features/preview/ui/PreviewBarApp");
      return function PopupRoot() {
        return <PreviewBarApp />;
      };
    }
    case WINDOW_KIND.MAIN: {
      // Read beside the shell: named here, the light controls both faces of the window show are a chunk
      // of their own, with a size of their own (docs/architecture/build-and-release.md).
      const [{ default: App }] = await Promise.all([import("./App"), import("./features/lights/ui/QuickLights")]);
      return function MainRoot() {
        return <App />;
      };
    }
  }
}

/** Rethrows a failed root import during render, so the window's own boundary handles it. */
function failedRoot(error: unknown): ComponentType {
  return function FailedRoot(): never {
    throw error;
  };
}

// Started before the language read, so the chunk and the shell-state IPC run
// in parallel. Never rejects: see `failedRoot`.
const windowRoot = loadWindowRoot(windowKind).catch((err: unknown) => {
  console.error(`[LumaSync] could not load the ${windowKind} window's root module:`, err);
  return failedRoot(err);
});

/** A crash before the shell's boot showed the main window would leave its error screen hidden with it. */
function showCrashedMainWindow() {
  showAtLaunch().catch((err: unknown) => {
    console.error("[LumaSync] showing the window for its error screen failed:", err);
  });
}

/**
 * Each window carries an error boundary suited to it — opaque card for chrome
 * windows, invisible fallback for the transparent twin (see file header).
 */
function renderRoot(Root: ComponentType) {
  const tree =
    windowKind === WINDOW_KIND.TWIN || windowKind === WINDOW_KIND.SCENE ? (
      // TwinErrorBoundary renders nothing on failure — an opaque fallback
      // here would blanket the display. See docs/architecture/ui-and-shell.md.
      <TwinErrorBoundary>
        <Root />
      </TwinErrorBoundary>
    ) : (
      <GlobalErrorBoundaryWithI18n
        onCaught={windowKind === WINDOW_KIND.MAIN ? showCrashedMainWindow : undefined}
        ownTitleBar={windowKind === WINDOW_KIND.MAIN}
      >
        <Root />
      </GlobalErrorBoundaryWithI18n>
    );
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <Providers>{tree}</Providers>
    </React.StrictMode>,
  );
}

async function bootstrap() {
  markStartup("frontend running");
  // One read serves the language and the preferences, before the first render: reduced motion
  // applied after it would let the first transitions run.
  const state = shellStore.load();
  followMotionPreference(state);

  const language = await resolveInitialLanguage(() => state);
  await initI18n(language);
  markStartup("language ready");
  // The bar is hidden and reused, never rebuilt, so it would keep the
  // language it was created in; the main window switches itself.
  if (windowKind === WINDOW_KIND.POPUP) followSavedLanguage();

  const root = await windowRoot;
  markStartup("root module in");
  // The scenes row and the list of apps open on what is stored, not on a default sliding to it.
  if (windowKind === WINDOW_KIND.MAIN) {
    const [{ hydrateScenes }, { hydrateAppRules }] = await Promise.all([
      import("./features/scenes/state/scenesStore"),
      import("./features/app-light/state/appRulesStore"),
    ]);
    await state.then(hydrateScenes, () => hydrateScenes());
    await state.then(hydrateAppRules, () => hydrateAppRules({}));
  }
  renderRoot(root);
}

bootstrap().catch((err) => {
  // Bootstrap failure is non-fatal: fall back to English i18n and render anyway
  console.error("[LumaSync] Bootstrap error:", err);
  followMotionPreference();
  // Render even if the fallback init also fails — an uninitialised i18next
  // echoes keys, but skipping renderRoot leaves a permanently blank webview
  // with the ErrorBoundary trapped inside a tree that never mounted.
  initI18n("en")
    .catch((initErr) => {
      console.error("[LumaSync] Fallback i18n init failed:", initErr);
    })
    .finally(() => {
      void windowRoot.then(renderRoot);
    });
});
