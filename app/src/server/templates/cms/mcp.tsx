import { Flash } from "../../components/flash";
import { Layout } from "../../components/layouts";
import { PageHeader } from "../../components/page-header";
import { MCP_SCOPE } from "../../mcp/oauth/config";
import type { McpGrantSummary } from "../../mcp/oauth/tokens";
import { SITE_NAME } from "../../services/seo";
import type { User } from "../../services/users";
import { formatWhen } from "../../utils/format";

export interface McpPageProps {
  user: User;
  navCsrfToken?: string;
  /** One token per revoke form, keyed by grant id. */
  revokeCsrfTokens: Record<string, string>;
  grants: McpGrantSummary[];
  /** The MCP endpoint a client is pointed at, e.g. https://cms.example.com/mcp. */
  serverUrl: string;
  notice?: string | null;
  error?: string | null;
}

const GrantMeta = ({ grant }: { grant: McpGrantSummary }) => (
  <span className="cms-slot-meta">
    <strong>{grant.clientName}</strong>
    <span> as {grant.identityEmail ?? "a removed account"}</span>
    <span> ({grant.scope === MCP_SCOPE ? "full access" : "drafts only"})</span>
    {grant.revokedAt ? (
      <span className="cms-removed">
        {" "}
        — revoked {formatWhen(grant.revokedAt)} UTC
      </span>
    ) : (
      <>
        <span> — connected {formatWhen(grant.createdAt)} UTC</span>
        <span>
          {grant.lastUsedAt
            ? `, last used ${formatWhen(grant.lastUsedAt)} UTC`
            : ", never used"}
        </span>
      </>
    )}
  </span>
);

/**
 * How an editor connects Claude or ChatGPT, and what to ask once they have.
 * Shown whether or not anything is connected: the person who connected the
 * first app is rarely the one reading this page next. The URL is plain,
 * selectable text, so copying it needs no script.
 */
const ConnectGuide = ({ serverUrl }: { serverUrl: string }) => (
  <section className="cms-page cms-guide" aria-labelledby="connect-heading">
    <h2 id="connect-heading">How to connect</h2>
    <p>
      Claude and ChatGPT can work on this site's content for you: draft a page,
      fix a typo, add a FAQ, then show you a preview before anything goes live.
      They connect through MCP, the link these apps use to reach other tools.
      This is the address to give them:
    </p>
    <p className="cms-guide-url">
      <code>{serverUrl}</code>
    </p>

    <div className="cms-guide-apps">
      <details>
        <summary>Connect Claude</summary>
        <ol>
          <li>
            In Claude, open <strong>Customize</strong>, then{" "}
            <strong>Connectors</strong>.
          </li>
          <li>
            Choose <strong>Add</strong>, then{" "}
            <strong>Add custom connector</strong>, and paste the address.
          </li>
          <li>
            Give it this site's name, set <strong>Sign-in method</strong> to{" "}
            <strong>OAuth</strong>, and choose <strong>Add</strong>.
          </li>
          <li>
            Choose <strong>Connect</strong>, sign in here if asked, and approve
            the request.
          </li>
          <li>
            In a chat, turn it on from the <strong>+</strong> menu under{" "}
            <strong>Connectors</strong>.
          </li>
        </ol>
        <p className="cms-guide-note">
          On a Team or Enterprise plan, an owner adds the connector once under{" "}
          <strong>Organization settings</strong>; everyone else then only
          chooses <strong>Connect</strong>.
        </p>
      </details>
      <details>
        <summary>Connect ChatGPT</summary>
        <ol>
          <li>
            Open <strong>Plugins</strong>, choose <strong>+</strong>, then{" "}
            <strong>Add custom MCP server</strong>.
          </li>
          <li>
            Give it this site's name and paste the address under{" "}
            <strong>Connection</strong>.
          </li>
          <li>
            Choose OAuth sign-in, confirm, and choose{" "}
            <strong>Create as a plugin</strong>.
          </li>
          <li>Sign in here if asked, and approve the request.</li>
          <li>
            In a new chat, type <strong>@</strong> and pick it.
          </li>
        </ol>
        <p className="cms-guide-note">
          ChatGPT allows this on Business, Enterprise and Edu workspaces, and
          only an admin or owner can add it.
        </p>
      </details>
    </div>

    <h3>What to ask</h3>
    <ul>
      <li>
        “Draft a news post from these notes and send me the preview link.”
      </li>
      <li>“Fix the typo in the About page's heading, then publish it.”</li>
      <li>“Add a question about planning fees to the FAQs.”</li>
      <li>“Replace the July report PDF with this one.”</li>
      <li>“Add a Contact link to the footer menu.”</li>
      <li>“Which pages still have unpublished changes?”</li>
    </ul>

    <h3>Good to know</h3>
    <ul>
      <li>
        It works in drafts until you say publish, and a preview link shows a
        draft on the real site before anyone else sees it.
      </li>
      <li>
        It acts as you, and the history shows its changes as yours. When you
        approve it, choose what it can do. <strong>Full access</strong> includes
        publishing, unpublishing and deleting. <strong>Drafts only</strong>{" "}
        reads content and saves drafts, and can't change what visitors see: use
        it for anything that runs without you watching.
      </li>
      <li>
        To change what an app can do, connect it again and choose the other
        option. If it then shows twice below, disconnect the older one, which
        still works until you do.
      </li>
      <li>
        <strong>Disconnect</strong> below stops an app straight away. Connect it
        again from the app whenever you like.
      </li>
    </ul>
  </section>
);

/**
 * The Connected apps screen.
 *
 * One grant is one consent: a client, the person it acts as, and whether
 * it has full access or drafts only. Revoking is a POST with its own CSRF token bound
 * to the grant's path, so a link prefetch cannot disconnect anything.
 */
export const McpPage = ({
  user,
  navCsrfToken,
  revokeCsrfTokens,
  grants,
  serverUrl,
  notice,
  error,
}: McpPageProps) => {
  const active = grants.filter((grant) => !grant.revokedAt);
  const revoked = grants.filter((grant) => grant.revokedAt);

  return (
    <Layout
      title={`Connected apps - ${SITE_NAME}`}
      name="cms"
      description="Apps connected to this CMS through MCP."
      canonicalPath="/cms/mcp"
      user={user}
      csrfToken={navCsrfToken}
      noindex
    >
      <PageHeader
        title="Connected apps"
        description={
          <>
            Claude, ChatGPT and other apps you connect work on this site's
            content as the person who approved them, with full access or drafts
            only. Disconnecting one stops it immediately.
          </>
        }
      />

      {notice && <Flash tone="success" title={notice} dismissible />}
      {error && <Flash tone="error" title={error} dismissible />}

      <ConnectGuide serverUrl={serverUrl} />

      <section className="cms-page" aria-labelledby="connected-heading">
        <h2 id="connected-heading">Connected</h2>
        {active.length === 0 ? (
          <div className="empty-state" role="status">
            <span className="empty-state-title">No apps are connected yet</span>
            <span>
              Add <code>{serverUrl}</code> in Claude or ChatGPT and approve the
              consent screen.
            </span>
          </div>
        ) : (
          <ul className="cms-slot-list">
            {active.map((grant) => (
              <li key={grant.id}>
                <GrantMeta grant={grant} />
                <form
                  method="POST"
                  action={`/cms/mcp/${grant.id}/revoke`}
                  className="cms-inline-form"
                  data-confirm="The app loses access immediately. You can connect it again from the client."
                  data-confirm-title={`Disconnect ${grant.clientName}?`}
                  data-confirm-label="Disconnect"
                >
                  <input
                    type="hidden"
                    name="_csrf"
                    value={revokeCsrfTokens[grant.id] ?? ""}
                  />
                  <button
                    type="submit"
                    className="btn btn-ghost"
                    aria-label={`Disconnect ${grant.clientName}`}
                  >
                    Disconnect
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      {revoked.length > 0 && (
        <section className="cms-page" aria-labelledby="revoked-heading">
          <h2 id="revoked-heading">Disconnected</h2>
          <ul className="cms-slot-list">
            {revoked.map((grant) => (
              <li key={grant.id}>
                <GrantMeta grant={grant} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </Layout>
  );
};
