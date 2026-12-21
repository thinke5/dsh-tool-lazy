/** Inject the settings-section stylesheet once per document. */
import styles from "./styles.css?inline";

export const STYLE_ID = "dsh-tool-lazy-styles";

export function ensureStyle(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID) !== null) return;
  const node = document.createElement("style");
  node.id = STYLE_ID;
  node.textContent = styles;
  document.head.append(node);
}
