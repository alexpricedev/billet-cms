import type { BunRequest } from "bun";
import {
  landing,
  llmsTxt,
  robotsTxt,
  securityTxt,
  sitemap,
  webmanifest,
} from "../controllers/app";
import { account, handoff, logout, signIn } from "../controllers/auth";
import {
  collections,
  connectedApps,
  dashboard,
  drafts,
  exportTokens,
  files,
  media,
  menuForm,
  menuHistory,
  menuPublish,
  menus,
  pagePublish,
  pages,
  records,
  slotForm,
  slotHistory,
  slotPublish,
  slots,
  tags,
  videos,
} from "../controllers/cms";
import { isVideoUploadsEnabled } from "../services/videos/config";
import { render404 } from "../utils/errors";
import { createRouteHandler } from "../utils/route-handler";

type Handler = (req: BunRequest) => Response | Promise<Response>;

/** Answer 404 for the whole video library while this CMS has uploads off. */
const videoRoute =
  (handler: Handler): Handler =>
  (req) =>
    isVideoUploadsEnabled() ? handler(req) : render404();

// `/health` is not here: it is answered by the catch-all fallback so it stays
// up when the database is down. See `handleFallback`.
export const appRoutes = {
  // The CMS root is a redirect, not a page: the bare origin goes to the CMS
  // surface, which is guarded, so a signed-out visitor is handed to the site's
  // sign-in route. See `controllers/app/landing.ts`.
  "/": landing.index,
  "/robots.txt": robotsTxt.index,
  "/site.webmanifest": webmanifest.index,
  "/sitemap.xml": sitemap.index,
  "/llms.txt": llmsTxt.index,
  "/.well-known/security.txt": securityTxt.index,
  // The CMS has no sign-in of its own. A signed-out visitor is sent here, and
  // this route hands them to the site's sign-in route — see `controllers/auth/
  // sign-in.tsx` and the plugin's `handleCmsSignIn`.
  "/sign-in": signIn.index,
  "/account": account.index,
  // The account page's Theme card. Its own path so the CSRF token is bound to
  // the form that minted it, and a save redirects back to the page.
  "/account/theme": createRouteHandler({
    POST: account.saveTheme,
  }),
  // The CMS's own surface. /cms sends people to the Pages tree. Shared
  // content (/cms/slots) lists the slots a site published, apart from any
  // page; /cms/slots/:id is the generated editor for one, with publish and
  // history alongside it. Each write is its own path so a refresh repeats a
  // redirect, and carries a CSRF token bound to that path.
  "/cms": dashboard.index,
  // Every draft on the site, whatever screen it was written on. The POSTs name
  // their drafts in the body, so one page can act on several; /confirm writes
  // nothing and stands between ticking drafts and publishing them.
  "/cms/drafts": drafts.index,
  "/cms/drafts/confirm": createRouteHandler({ POST: drafts.confirm }),
  "/cms/drafts/publish": createRouteHandler({ POST: drafts.publish }),
  "/cms/drafts/discard": createRouteHandler({ POST: drafts.discard }),
  "/cms/drafts/preview": createRouteHandler({ POST: drafts.preview }),
  "/cms/slots": slots.index,
  "/cms/slots/:id": createRouteHandler({
    GET: slotForm.index,
    POST: slotForm.create,
  }),
  "/cms/slots/:id/publish": createRouteHandler({
    POST: slotPublish.publish,
  }),
  "/cms/slots/:id/discard": createRouteHandler({
    POST: slotPublish.discard,
  }),
  "/cms/slots/:id/restore": createRouteHandler({
    POST: slotPublish.restore,
  }),
  "/cms/slots/:id/history": slotHistory.index,
  // Menus: the link trees a site declares, edited like a slot (draft,
  // publish, history, restore) but with no preview. The editor's row actions
  // post to the editor's own path, so they need no route of their own.
  "/cms/menus": menus.index,
  "/cms/menus/:id": createRouteHandler({
    GET: menuForm.index,
    POST: menuForm.create,
  }),
  "/cms/menus/:id/publish": createRouteHandler({
    POST: menuPublish.publish,
  }),
  "/cms/menus/:id/discard": createRouteHandler({
    POST: menuPublish.discard,
  }),
  "/cms/menus/:id/restore": createRouteHandler({
    POST: menuPublish.restore,
  }),
  "/cms/menus/:id/history": menuHistory.index,
  // Collections: records many pages share. A record's editor lives at its own
  // id, beside the list it belongs to; every write is its own path, so its
  // CSRF token is bound to that action alone.
  "/cms/collections": collections.index,
  "/cms/collections/:name": collections.records,
  "/cms/collections/:name/new": createRouteHandler({
    GET: collections.newRecord,
    POST: collections.create,
  }),
  "/cms/collections/:name/move": createRouteHandler({
    POST: collections.move,
  }),
  "/cms/records/:id": createRouteHandler({
    GET: records.form,
    POST: records.save,
  }),
  "/cms/records/:id/publish": createRouteHandler({ POST: records.publish }),
  "/cms/records/:id/discard": createRouteHandler({ POST: records.discard }),
  "/cms/records/:id/unpublish": createRouteHandler({
    POST: records.unpublish,
  }),
  "/cms/records/:id/duplicate": createRouteHandler({
    POST: records.duplicate,
  }),
  "/cms/records/:id/delete": createRouteHandler({ POST: records.remove }),
  // The CMS's own pages: created against a page type, served by the site's
  // catch-all at their URL, with the 301 a rename writes shown alongside.
  // `/cms/pages/new` is declared so the static segment wins over `:id`.
  "/cms/pages": pages.index,
  "/cms/pages/move": createRouteHandler({
    POST: pages.move,
  }),
  "/cms/pages/new": createRouteHandler({
    GET: pages.newPage,
    POST: pages.create,
  }),
  "/cms/pages/:id": createRouteHandler({
    GET: pages.form,
    POST: pages.save,
  }),
  "/cms/pages/:id/publish": createRouteHandler({
    POST: pagePublish.publish,
  }),
  "/cms/pages/:id/preview": createRouteHandler({
    POST: pagePublish.preview,
  }),
  "/cms/pages/:id/discard": createRouteHandler({
    POST: pagePublish.discard,
  }),
  "/cms/pages/:id/restore": createRouteHandler({
    POST: pagePublish.restore,
  }),
  "/cms/pages/:id/delete": createRouteHandler({
    GET: pages.confirmDelete,
    POST: pages.destroy,
  }),
  "/cms/pages/:id/history": pagePublish.history,
  // The media library: the reuse list and one upload form, then an image's own
  // detail (alt, focal point, uses, delete). `/cms/media/:id/delete` is
  // declared after `:id` but Bun matches the longer path first; both are real
  // paths, not a catch-all.
  "/cms/media": createRouteHandler({
    GET: media.index,
    POST: media.upload,
  }),
  // The image picker's JSON options. Declared beside the library it pages; a
  // static segment, so it wins over `/cms/media/:id` whatever the order.
  "/cms/media/options": createRouteHandler({
    GET: media.options,
  }),
  "/cms/media/:id": createRouteHandler({
    GET: media.form,
    POST: media.save,
  }),
  "/cms/media/:id/delete": createRouteHandler({
    GET: media.confirmDelete,
    POST: media.destroy,
  }),
  // The files library: PDFs only. Every write is a plain form; a file's
  // rename, replace and delete are each their own path, so each CSRF token is
  // bound to that action alone.
  "/cms/files": createRouteHandler({
    GET: files.index,
    POST: files.upload,
  }),
  "/cms/files/:id": createRouteHandler({
    GET: files.show,
    POST: files.rename,
  }),
  "/cms/files/:id/replace": createRouteHandler({ POST: files.replace }),
  "/cms/files/:id/delete": createRouteHandler({
    GET: files.confirmDelete,
    POST: files.destroy,
  }),
  // The video library. The two routes that take a video are in
  // `videoUploadRoutes`; captions are small, so they are here.
  "/cms/videos": videoRoute(videos.index),
  "/cms/videos/captions": videoRoute(
    createRouteHandler({ POST: videos.captions }),
  ),
  "/cms/videos/:id": videoRoute(
    createRouteHandler({
      GET: videos.show,
      POST: videos.rename,
    }),
  ),
  "/cms/videos/:id/delete": videoRoute(
    createRouteHandler({
      GET: videos.confirmDelete,
      POST: videos.destroy,
    }),
  ),
  // Tags: one set every collection shares. Each tag's save and delete is its
  // own path, so its CSRF token is bound to that action alone.
  "/cms/tags": createRouteHandler({
    GET: tags.index,
    POST: tags.create,
  }),
  "/cms/tags/:id": createRouteHandler({ POST: tags.save }),
  "/cms/tags/:id/delete": createRouteHandler({ POST: tags.remove }),
  // Export tokens: admin-created credentials for `cms:pull`. A create shows the
  // raw token once (no redirect), and a revoke retires the row in place.
  "/cms/export": createRouteHandler({
    GET: exportTokens.index,
    POST: exportTokens.create,
  }),
  "/cms/export/:id/revoke": createRouteHandler({
    POST: exportTokens.revoke,
  }),
  // Connected apps: the OAuth grants on this CMS. A revoke is a POST with its
  // own CSRF token and disconnects the client immediately; the row stays as
  // history rather than being deleted.
  "/cms/mcp": connectedApps.index,
  "/cms/mcp/:id/revoke": createRouteHandler({
    POST: connectedApps.revoke,
  }),
  // The Edit content handoff and CMS sign-in both arrive as a single-use token
  // the site minted, so both render a confirm step on GET and spend the token on
  // POST: a token a browser prefetch or a link scanner could burn by fetching
  // the URL would otherwise leave the person staring at a dead link.
  "/handoff": createRouteHandler({
    GET: handoff.index,
    POST: handoff.create,
  }),
  "/auth/logout": createRouteHandler({
    POST: logout.create,
  }),
};

/**
 * The routes that take a video, kept apart because they alone may be sent more
 * than `MAX_REQUEST_BODY_BYTES`. `main.ts` mounts them outside `limitBodies`, so
 * a route belongs here only if it checks who is asking before it reads its body,
 * and never holds that body in memory.
 */
export const videoUploadRoutes = {
  "/cms/videos/upload": videoRoute(createRouteHandler({ POST: videos.upload })),
  "/cms/videos/:id/replace": videoRoute(
    createRouteHandler({ POST: videos.replace }),
  ),
};
