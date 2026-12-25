import { useTranslation } from "react-i18next";

import { IconTrash } from "@/shared/ui/icons";

import type { CardRender } from "./card";
import { duplicateVerb, rotateVerb } from "./cardFields";
import styles from "./CardParts.module.css";

export interface GroupSelection {
  ids: ReadonlySet<string>;
  names: readonly string[];
  /** Whether Delete takes anything away: a group of locked pieces and Hue lights stays as it is. */
  removable: boolean;
  /** A Hue light is the bridge's: it stays when the rest goes. */
  holdsHue: boolean;
  /** Whether a drag moves any of them: locked ones stay. */
  movesTogether: boolean;
  /** Whether R turns any of them, and whether one of them has a copy. */
  turns: boolean;
  copies: boolean;
  onRotate: () => void;
  onDuplicate: () => void;
  /** What the Delete key does. */
  onDelete: () => void;
}

/** Several objects at once: how many, which, and what is done to them all: the two icons a single piece has, and
 *  the bin by its word, since it takes more than one. */
export function GroupCard({ group, children }: { group: GroupSelection; children: CardRender }) {
  const { t } = useTranslation();
  return children({
    id: "group",
    mark: <span className={styles.count}>{group.names.length}</span>,
    name: t("roomMap:dock.groupSelected", { count: group.names.length }),
    status: { text: group.names.join(", ") },
    roomy: true,
    main: {
      label: t("roomMap:dock.deleteAll"),
      icon: <IconTrash />,
      disabled: !group.removable,
      title: group.holdsHue ? t("roomMap:dock.deleteAllHue") : undefined,
      testId: "dock-delete-all",
      last: true,
      onPress: group.onDelete,
    },
    quick: group.movesTogether
      ? [{ key: "together", label: "", kind: "node", span: 4, wide: 5, rank: 2, node: <span className={styles.aside}>{t("roomMap:dock.groupHint")}</span> }]
      : [],
    more: [],
    // Disabled rather than away, so neither ever stands in the other's place.
    verbs: [rotateVerb(t, group.onRotate, !group.turns), { ...duplicateVerb(t, group.onDuplicate), disabled: !group.copies }],
    moreVerbs: [],
  });
}
