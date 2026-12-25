const LATIN = /^\p{Script=Latin}$/u;

/**
 * The letter a key prints, in lower case: "z" is KeyY on a German keyboard, KeyW on a French one and
 * KeyN on Turkish F. A layout that prints no Latin letter there (Cyrillic, Arabic, a dead key) answers
 * by the key's place on a US keyboard, or its letter shortcuts would have no key at all.
 */
export function pressedLetter({ key, code }: Pick<KeyboardEvent, "key" | "code">): string | null {
  if (LATIN.test(key)) return key.toLowerCase();
  return /^Key([A-Z])$/.exec(code)?.[1]?.toLowerCase() ?? null;
}
