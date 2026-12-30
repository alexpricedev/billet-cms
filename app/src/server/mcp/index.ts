/**
 * The MCP server factory.
 *
 * One server instance per HTTP request; the factory receives the verified
 * `AuthInfo` and hands the resolved CMS identity to every tool. Nothing here
 * touches the database directly — the tools call `services/content`,
 * `services/media` and `services/files`, the same functions the CMS's forms
 * call.
 */
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { savingThrough } from "../services/content";
import { SITE_NAME } from "../services/seo";
import { isVideoUploadsEnabled } from "../services/videos/config";
import { MAX_MCP_REQUEST_BODY_BYTES } from "../utils/request-body";
import { actorFromAuthInfo, connectorFromAuthInfo } from "./auth";
import { canChangeLiveSite, canUseTool } from "./scopes";
import { registerDiscardTools } from "./tools/discard";
import { registerFileTools } from "./tools/files";
import { registerMediaTools } from "./tools/media";
import { registerReadTools } from "./tools/read";
import { registerRecordTools } from "./tools/records";
import { registerTagTools } from "./tools/tags";
import { registerUnpublishTools } from "./tools/unpublish";
import { registerVideoTools } from "./tools/videos";
import { registerWriteTools } from "./tools/write";

const INSTRUCTIONS = `${SITE_NAME} holds four kinds of content, and the tags records carry:
- slots: fixed places in the site's templates (for example home.hero), each filled by one block type.
- menus: the site's navigation (for example header), each a tree of page links,
  file links, URL links and label-only headings. list_menus, get_menu, save_menu, publish_menu.
- pages: documents an editor creates against a page type, served at a URL. A page
  type may declare typed fields of its own; they are saved under fields with save_page.
- records: entries in a collection (for example faqs or people) that pages show
  and that ref fields point at. list_collections, then list_records and get_record.
- tags: one set of labels every collection shares. A tag field stores tag ids:
  list_tags for the ids, save_tag to add one. Tags have no draft; a change is live.

Start with get_context, then read the exact target with get_slot, get_menu or get_page.
Every save needs the baseRevisionId that read returned; a stale one is refused
instead of overwriting someone else's work.

save_slot, save_menu, save_page and save_record create DRAFTS. They do not change the
public site. publish_slot, publish_menu, publish_page and publish_record make a revision live
within about a second — only do that when the person asked for it. unpublish_page and
unpublish_record take one off the live site and keep its drafts: only when the person asked
for that, and only after showing them what the first call says it affects. discard_draft goes
back to the live version, leaving the site as it is. get_preview_url gives a link to the draft
on the real site, which is usually the better way to show a change.

Content is validated against schemas the site publishes on deploy. validate_slot
and validate_page check without writing. Block types, page types, slots and menus
are read-only: they come from the site's code, not from the CMS.

Image fields take {mediaId, alt?}; get ids from list_media, or add an image with
upload_media (base64 bytes and alt text), which answers with its mediaId. A rich text field
takes a stored document; read the field tree first, and prefer keeping the
existing document's shape when editing a part of it.

Files are PDFs a link can point at: list_files for ids, upload_file (base64 bytes) to add
one. A link field or menu link takes {type: "file", fileId}; a rich text link mark takes
{type: "link", attrs: {fileId}} instead of an href. Links store the id, so replace_file
puts a new version behind every link at once, live within about a second with no publish.
delete_file refuses while content links to the file; show the person what does first.

A video field takes {url, title} with a YouTube or Vimeo link.`;

const VIDEO_INSTRUCTIONS = ` A video field whose definition says
upload: true also takes a video from the library: {provider: "upload", id, title}, with the
id from list_videos. Videos are uploaded, replaced and deleted by a person in the CMS.`;

const DRAFTS_ONLY = `This connection can read content and save drafts only. It has no tools that publish,
unpublish, discard, delete, upload, or change tags, images or files. When a change is ready,
give the person its preview link, or say what you drafted, and leave publishing to them.

`;

/**
 * Turn off every tool the connection's scope doesn't cover, as it registers.
 *
 * The SDK leaves a disabled tool out of `tools/list` and refuses a call to it,
 * so this holds however a call arrives. The route refuses it first, in words a
 * model can act on.
 */
const limitTools = (server: McpServer, scopes: readonly string[]): void => {
  const register = server.registerTool.bind(server);
  server.registerTool = ((...args: Parameters<typeof register>) => {
    const tool = register(...args);
    if (!canUseTool(scopes, args[0])) tool.disable();
    return tool;
  }) as typeof server.registerTool;
};

const handler = createMcpHandler(
  ({ authInfo }) => {
    const scopes = authInfo?.scopes ?? [];
    const fullAccess = canChangeLiveSite(scopes);
    const uploads = isVideoUploadsEnabled();
    const instructions = uploads
      ? INSTRUCTIONS + VIDEO_INSTRUCTIONS
      : INSTRUCTIONS;
    const server = new McpServer(
      { name: SITE_NAME, version: "0.1.0" },
      { instructions: fullAccess ? instructions : DRAFTS_ONLY + instructions },
    );
    limitTools(server, scopes);

    const actor = actorFromAuthInfo(authInfo);
    registerReadTools(server, actor);
    registerWriteTools(server, actor, { draftsOnly: !fullAccess });
    registerRecordTools(server, actor);
    registerUnpublishTools(server);
    registerDiscardTools(server, actor);
    registerTagTools(server, actor);
    registerMediaTools(server, actor);
    registerFileTools(server, actor);
    if (uploads) registerVideoTools(server);

    return server;
  },
  // The SDK's own 4 MiB default would refuse an upload_media or upload_file
  // call carrying anything over about 3 MB; the server-wide cap still applies
  // first.
  { legacy: "stateless", maxRequestBodySize: MAX_MCP_REQUEST_BODY_BYTES },
);

/** The endpoint. Everything a call saves is marked with the app that made it. */
export const mcpHandler: Pick<typeof handler, "fetch"> = {
  fetch: (request, options) =>
    savingThrough(connectorFromAuthInfo(options?.authInfo), () =>
      handler.fetch(request, options),
    ),
};
