/**
 * What each kind of connection may do.
 *
 * `content` is everything the tools offer. `content:draft` reads and saves
 * drafts, and can't change what the site's visitors get: for a job that runs
 * with nobody watching.
 *
 * Every tool is listed here with what it does. One that isn't listed, and any
 * scope that isn't known, is refused, so a tool added later stays out of a
 * drafts-only connection until someone puts it in.
 */
import { MCP_DRAFT_SCOPE, MCP_SCOPE } from "./oauth/config";

/**
 * - `read` writes nothing an editor or a visitor would see.
 * - `draft` saves work that waits for Publish.
 * - `live` changes the site, or the libraries and tags it reads, at once — or,
 *   for `discard_draft`, sets aside a draft someone else may have written.
 */
export type ToolAccess = "read" | "draft" | "live";

export const TOOL_ACCESS: ReadonlyMap<string, ToolAccess> = new Map([
  ["get_context", "read"],
  ["get_profile", "read"],
  ["list_slots", "read"],
  ["get_slot", "read"],
  ["list_menus", "read"],
  ["get_menu", "read"],
  ["list_pages", "read"],
  ["get_page", "read"],
  ["list_revisions", "read"],
  ["get_revision", "read"],
  ["list_media", "read"],
  ["get_preview_url", "read"],
  ["list_collections", "read"],
  ["list_records", "read"],
  ["get_record", "read"],
  ["list_tags", "read"],
  ["list_files", "read"],
  ["get_file", "read"],
  ["list_videos", "read"],
  ["get_video", "read"],
  ["validate_slot", "read"],
  ["validate_page", "read"],

  ["save_slot", "draft"],
  ["save_menu", "draft"],
  ["create_page", "draft"],
  ["save_page", "draft"],
  ["save_record", "draft"],

  ["publish_slot", "live"],
  ["publish_menu", "live"],
  ["publish_page", "live"],
  ["publish_record", "live"],
  ["unpublish_page", "live"],
  ["unpublish_record", "live"],
  ["discard_draft", "live"],
  ["move_page", "live"],
  ["save_tag", "live"],
  ["delete_tag", "live"],
  // An upload is public at its own address as soon as it lands.
  ["upload_media", "live"],
  ["update_media", "live"],
  ["upload_file", "live"],
  // A menu link with no label of its own shows the file's name.
  ["rename_file", "live"],
  ["replace_file", "live"],
  ["delete_file", "live"],
]);

/** Whether a connection holding `scopes` can change the live site. */
export const canChangeLiveSite = (scopes: readonly string[]): boolean =>
  scopes.includes(MCP_SCOPE);

/** Whether a connection holding `scopes` may call a tool. */
export const canUseTool = (
  scopes: readonly string[],
  tool: string,
): boolean => {
  if (canChangeLiveSite(scopes)) return true;
  if (!scopes.includes(MCP_DRAFT_SCOPE)) return false;
  const access = TOOL_ACCESS.get(tool);
  return access === "read" || access === "draft";
};

/** What a refused call is told: what to do instead, for a model to pass on. */
export const outOfScopeMessage = (tool: string): string =>
  `This connection can only read content and save drafts, so it can't use ${tool}. Nothing changed. A person can make the change in the CMS, or connect the app again with full access.`;
