import type { ParseKeys } from "i18next";

import type { I18N_NAMESPACES } from "./namespaces";

/** Mirrors a translation module's shape so a missing/extra/mis-nested TR key fails to compile. */
export type Catalogue<T> = {
  [K in keyof T]: T[K] extends string ? string : Catalogue<T[K]>;
};

type PluralForm = "zero" | "one" | "two" | "few" | "many" | "other";

/** The forms a counted text may take in a language that counts otherwise than English. */
type PluralKeys<K> = K extends `${infer Base}_other` ? `${Base}_${PluralForm}` : never;

/** A language beside the English and Turkish pair: known keys only, and any may be absent, which reads in English. */
export type AddedCatalogue<T> = {
  [K in keyof T]?: T[K] extends string ? string : AddedCatalogue<T[K]>;
} & { [K in PluralKeys<keyof T>]?: string };

/** Every valid colon-qualified key (`"hue:status.pairingBody"`) — for key literals stored in data, not passed inline to `t()`. */
export type TranslationKey = ParseKeys<typeof I18N_NAMESPACES>;
