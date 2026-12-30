/**
 * What the Files and Videos screens both show about a library item: what uses
 * it, and the name it was uploaded as.
 */
import type { ContentUsage } from "../../services/content/usage";

const USAGE_PATHS: Record<ContentUsage["kind"], string> = {
  page: "pages",
  slot: "slots",
  record: "records",
  menu: "menus",
};

const USAGE_KINDS: Record<ContentUsage["kind"], [string, string]> = {
  page: ["page", "pages"],
  slot: ["slot", "slots"],
  record: ["record", "records"],
  menu: ["menu", "menus"],
};

/** "1 page", "2 pages and 1 menu": a kind with no uses is left out. */
export const usageSummary = (usage: ContentUsage[]): string => {
  const parts = (Object.keys(USAGE_KINDS) as ContentUsage["kind"][])
    .map((kind) => {
      const count = usage.filter((entry) => entry.kind === kind).length;
      const [one, many] = USAGE_KINDS[kind];
      return count > 0 ? `${count} ${count === 1 ? one : many}` : null;
    })
    .filter((part): part is string => part !== null);
  return parts.length <= 2
    ? parts.join(" and ")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
};

/** Where a use is: live, in a draft, or both. */
const usageState = (entry: ContentUsage): string =>
  entry.published && entry.draft
    ? "Published and draft"
    : entry.published
      ? "Published"
      : "Draft";

/**
 * A filename that ellipsises from the middle when it is too long for its row:
 * the stem shortens and the extension stays, so a list of them still
 * says which is which. The full name is the chip's title.
 */
export const FilenameChip = ({ filename }: { filename: string }) => {
  const dot = filename.lastIndexOf(".");
  const split = dot > 0 && filename.length - dot <= 6;
  return (
    <code className="cms-file-filename" title={filename}>
      <span className="cms-file-stem">
        {split ? filename.slice(0, dot) : filename}
      </span>
      {split && filename.slice(dot)}
    </code>
  );
};

/** Everything using a library item, for its detail and its delete confirm. */
export const UsageList = ({ usage }: { usage: ContentUsage[] }) => (
  <ul className="cms-delete-list">
    {usage.map((entry) => (
      <li key={`${entry.kind}:${entry.id}`}>
        <span>
          <a href={`/cms/${USAGE_PATHS[entry.kind]}/${entry.id}`}>
            {entry.label}
          </a>{" "}
          <code>{entry.detail}</code>
        </span>
        <span className="cms-file-use-state">{usageState(entry)}</span>
      </li>
    ))}
  </ul>
);
