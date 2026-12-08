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
}

export type RecordOptions = Map<string, RecordOption[]>;
