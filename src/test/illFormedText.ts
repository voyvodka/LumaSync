const HALF = /\p{Surrogate}/u;

const refuse = (text: string) => {
  if (HALF.test(text)) throw new Error("lone leading surrogate in hex escape");
};

/** What Rust gets of a value: `invoke` sends it as JSON, and serde_json refuses the whole message for one half of a
 *  character in it, in a text or in a key. A file double that takes it hides that nothing can be saved any more. */
export function asRustReads<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value), (key, one: unknown) => {
    refuse(key);
    if (typeof one === "string") refuse(one);
    return one;
  }) as T;
}
