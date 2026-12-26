import styles from "./BackButton.module.css";

/** Back to the page a step was opened from, ahead of its heading. */
export function BackButton({ label, onClick, testId }: { label: string; onClick: () => void; testId: string }) {
  return (
    <button type="button" className={styles.back} aria-label={label} onClick={onClick} data-testid={testId}>
      ‹
    </button>
  );
}
