import { type ComponentType, createElement, lazy, useCallback, useEffect, useState } from "react";

export interface PreloadableComponent<P extends object> {
  /** Suspends until the chunk is loaded; render it inside a `<Suspense>`. */
  Component: ComponentType<P>;
  /** Starts the chunk download without rendering. Idempotent. */
  preload: () => void;
}

/** Stands in for a component whose chunk could not be read. */
export interface UnloadedProps {
  onRetry: () => void;
}

/**
 * `React.lazy` with a preload handle.
 *
 * A fresh `lazy` suspends on its first render even when its chunk is already
 * in, which commits the fallback for a frame. So an instance mounted after the
 * chunk arrived renders the loaded component directly. The choice is held in
 * state so an instance can never change element type mid-life, which would
 * remount the section and drop its state.
 *
 * A chunk that cannot be read goes to the nearest error boundary, or to `Unloaded` where one is
 * given. A failed preload costs nothing: the next one, or the render, reads the chunk again.
 */
export function preloadableComponent<P extends object>(
  name: string,
  load: () => Promise<ComponentType<P>>,
  Unloaded?: ComponentType<UnloadedProps>,
): PreloadableComponent<P> {
  let pending: Promise<ComponentType<P>> | null = null;
  let loaded: ComponentType<P> | null = null;

  const start = (): Promise<ComponentType<P>> => {
    if (pending === null) {
      pending = load().then(
        (component) => {
          loaded = component;
          return component;
        },
        (error: unknown) => {
          pending = null;
          throw error;
        },
      );
    }
    return pending;
  };

  // With an `Unloaded`, each is handed `onRetry` beside its own props; only `Failed` reads it.
  type Part = ComponentType<P & UnloadedProps>;

  // React keeps what a lazy component resolved to, so another try needs another one.
  const read = (): Part =>
    lazy<Part>(() =>
      start().then(
        (component) => ({ default: component as Part }),
        (error: unknown) => {
          if (!Unloaded) throw error;
          console.error(`[LumaSync] the ${name} chunk could not be read:`, error);
          // Kept until it is on screen: a render suspended before its first commit starts over, and
          // would read the chunk again and again.
          current = Failed;
          return { default: Failed };
        },
      ),
    );

  function Failed({ onRetry }: UnloadedProps) {
    useEffect(() => {
      current = read();
    }, []);
    return Unloaded ? createElement(Unloaded, { onRetry }) : null;
  }

  let current: Part = read();

  function Preloadable(props: P) {
    const [Shown, show] = useState(() => (loaded as Part | null) ?? current);
    const onRetry = useCallback(() => show(() => (loaded as Part | null) ?? current), []);
    return createElement(Shown, Unloaded ? { ...props, onRetry } : (props as P & UnloadedProps));
  }
  Preloadable.displayName = `Preloadable(${name})`;

  return {
    Component: Preloadable,
    preload: () => {
      void start().catch((err: unknown) => {
        console.error(`[LumaSync] preloading the ${name} chunk failed:`, err);
      });
    },
  };
}
