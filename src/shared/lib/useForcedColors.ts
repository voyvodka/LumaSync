import { useMediaQuery } from "./useMediaQuery";

/** The system draws the page in its own few colours, as Windows' high contrast themes do. */
export function useForcedColors(): boolean {
  return useMediaQuery("(forced-colors: active)");
}
