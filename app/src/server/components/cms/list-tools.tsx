export interface ListToolsProps {
  /** Where the search posts to, by GET: the list's own path. */
  action: string;
  tabs: { label: string; href: string; count: number; current: boolean }[];
  search: string;
  /** The search box's name for a screen reader, and its placeholder. */
  searchLabel: string;
  /** What the open tab adds to the query, so a search stays inside it. */
  keep?: { name: string; value: string } | null;
}

/**
 * A long list's filter tabs, each with its count, and its search box. Links
 * and a GET form, so a filtered list has an address and needs no script.
 */
export const ListTools = ({
  action,
  tabs,
  search,
  searchLabel,
  keep,
}: ListToolsProps) => (
  <div className="list-tools">
    <nav className="list-tabs" aria-label="Show">
      {tabs.map((tab) => (
        <a
          key={tab.label}
          href={tab.href}
          aria-current={tab.current ? "true" : undefined}
        >
          {tab.label} <span>{tab.count}</span>
        </a>
      ))}
    </nav>
    <form method="GET" action={action} className="list-search">
      {keep && <input type="hidden" name={keep.name} value={keep.value} />}
      <label className="sr-only" htmlFor="list-search">
        {searchLabel}
      </label>
      <input
        type="search"
        id="list-search"
        name="q"
        value={search}
        placeholder="Search by title or URL"
      />
      <button type="submit" className="btn btn-secondary">
        Search
      </button>
    </form>
  </div>
);
