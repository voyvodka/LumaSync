/** Module-level pub-sub for hook instances that must hear each other without a shared parent. */
export interface EventBus<T> {
  emit(event: T): void;
  subscribe(listener: (event: T) => void): () => void;
}

/** `name` labels the log line when a listener throws; the others still hear the event. */
export function createEventBus<T>(name: string): EventBus<T> {
  const listeners = new Set<(event: T) => void>();

  return {
    emit(event) {
      // A copy, so a listener that unsubscribes mid-fanout cannot skip a sibling.
      for (const listener of Array.from(listeners)) {
        try {
          listener(event);
        } catch (err) {
          console.error(`[LumaSync] ${name} listener threw:`, err);
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
