/** The first letter alone, by the language's own rules: a word that opens a line, set inside one. The
 *  rest keeps its capitals, which carry meaning ("LEDs", a German noun). */
export function lowerFirst(text: string, language?: string): string {
  const [first = "", ...rest] = Array.from(text);
  return first.toLocaleLowerCase(language) + rest.join("");
}
