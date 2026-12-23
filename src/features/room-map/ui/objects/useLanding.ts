import { useState } from "react";

import styles from "./landing.module.css";

/**
 * The entrance of a piece the user just added, for the element that only draws it: the box that
 * holds the position and takes the pointer never scales. Read as the piece mounts and dropped once
 * played, since React moving the node later (a new stacking order) would play it again.
 */
export function useLanding(added: boolean) {
  const [landing, setLanding] = useState(added);
  return {
    className: landing ? styles.landing : undefined,
    onAnimationEnd: landing ? () => setLanding(false) : undefined,
  };
}
