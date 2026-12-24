import styles from "./ShortcutList.module.css";

export interface ShortcutItem {
  id: string;
  /** What it does. */
  label: string;
  /** One cap each, in the order they are pressed; a drag or a click is the last. */
  keys: readonly string[];
}

/** What the keys do, a line each, every key drawn as its own cap. */
export function ShortcutList({ items }: { items: readonly ShortcutItem[] }) {
  return (
    <dl className={styles.list}>
      {items.map(({ id, label, keys }) => (
        <div key={id} className={styles.row}>
          <dt>{label}</dt>
          <dd>
            {keys.map((key) => (
              <kbd key={key}>{key}</kbd>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}
