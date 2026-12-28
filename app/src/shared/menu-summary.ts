// What a menu item says on its closed row: its words and where it goes. The
// server renders it, and the client writes it again as the editor types, so it
// lives here for both.

export interface MenuItemParts {
  kind: string;
  /** The item's own words, or empty. */
  label: string;
  /** The chosen page's or file's name, or empty. */
  targetName: string;
  /** The page's address, the file's name or the typed URL, or empty. */
  target: string;
  newTab: boolean;
}

export const menuItemTitle = ({
  kind,
  label,
  targetName,
  target,
}: MenuItemParts): string =>
  label.trim() ||
  (kind === "label" ? "" : targetName || target.trim()) ||
  "New item";

export const menuItemGoes = ({
  kind,
  target,
  newTab,
}: MenuItemParts): string => {
  if (kind === "label") return "Heading, no link";
  if (!target.trim()) return "Choose where this goes";
  return newTab ? `${target.trim()}, new tab` : target.trim();
};
