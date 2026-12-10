/**
 * The records a `ref` field's picker offers, keyed by collection name.
 *
 * Read once per form (`loadRecordOptions` in `./records`) and threaded through
 * every control the way `pages` and `pickerImages` are, so a form with ten ref
 * fields over one collection costs one query.
 */
export interface RecordOption {
  id: string;
  /** The record's title field, from its newest saved revision. */
  title: string;
  /** False for a record that has never been published (the site can't see it). */
  published: boolean;
  /**
   * The labels of the tags its newest saved revision carries, for a collection
   * with a `tag()` field. The picker shows them beside the title, and its
   * search matches them, so typing a tag narrows the list to that group.
   */
  tags?: string[];
}

export type RecordOptions = Map<string, RecordOption[]>;

/**
 * The key a form's tags sit under in `RecordOptions`, beside the collections.
 *
 * Tags are offered the way a ref's records are — one read per form, threaded
 * through every control — so they share the map rather than adding a prop to
 * each. No collection can be named this: names are words joined by hyphens or
 * underscores (`assertName`), never `#`.
 */
export const TAG_OPTIONS_KEY = "#tags";
