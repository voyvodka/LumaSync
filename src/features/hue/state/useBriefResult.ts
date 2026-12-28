import { useCallback, useEffect, useRef, useState } from "react";

/** What came of a press, gone by itself after `dismissAfterMs`, or kept until the next without it. */
export function useBriefResult<T>(): [T | null, (result: T | null, dismissAfterMs?: number) => void] {
  const [result, setResult] = useState<T | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = useCallback((next: T | null, dismissAfterMs?: number) => {
    clearTimeout(timer.current);
    setResult(next);
    if (next !== null && dismissAfterMs !== undefined) timer.current = setTimeout(() => setResult(null), dismissAfterMs);
  }, []);
  return [result, show];
}
