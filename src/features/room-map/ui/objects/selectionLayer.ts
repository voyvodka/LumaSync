import { createContext, useContext } from "react";

/** The layer over the room, where a selected piece draws its frame and handles. */
export const SelectionLayerContext = createContext<HTMLDivElement | null>(null);

/** How far down that layer, in its own pixels, words may reach: under it the view's foot has the key hint and the dock. */
export const WordsFloorContext = createContext(Number.POSITIVE_INFINITY);

export function useSelectionLayer(): HTMLDivElement | null {
  return useContext(SelectionLayerContext);
}
