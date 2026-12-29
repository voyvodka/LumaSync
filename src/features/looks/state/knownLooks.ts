import { useEffect } from "react";

import { createStore, useStoreSelector } from "@/shared/lib/store";

import type { KnownLook } from "../model/lookFacts";

const store = createStore<KnownLook | undefined>(undefined);
let reading: Promise<KnownLook> | null = null;

/** The models, read once. Without them nothing is known by its name. */
export function readKnownLooks(): Promise<KnownLook> {
  reading ??= import("../model/knownLook")
    .then(({ knownLook }): KnownLook => knownLook)
    .catch((error: unknown): KnownLook => {
      console.error("[LumaSync] the models of known lights were not read:", error);
      return () => null;
    })
    .then((known) => {
      store.set(known);
      return known;
    });
  return reading;
}

/** `undefined` until they are read, which they are once somebody has a light they could tell. */
export function useKnownLooks(isAsked: boolean): KnownLook | undefined {
  useEffect(() => {
    if (isAsked) void readKnownLooks();
  }, [isAsked]);
  return useStoreSelector(store, (known) => known);
}
