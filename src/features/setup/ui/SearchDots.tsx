import styles from "./AddLight.module.css";

/** The search goes on; the first round, which is waited for, moves. */
export function SearchDots({ isMoving }: { isMoving: boolean }) {
  return (
    <span className={styles.dots} data-moving={isMoving || undefined} aria-hidden="true" data-testid="search-dots">
      <i />
      <i />
      <i />
    </span>
  );
}
