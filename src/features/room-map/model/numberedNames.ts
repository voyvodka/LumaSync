/** Things that share a name told apart by number: "Spot", "Spot 2", "Spot 3". */
export function numberedNames<T extends { id: string }>(items: readonly T[], nameOf: (item: T) => string): Map<string, string> {
  const names = new Map<string, string>();
  const seen = new Map<string, number>();
  for (const item of items) {
    const name = nameOf(item);
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    names.set(item.id, count === 1 ? name : `${name} ${count}`);
  }
  return names;
}
