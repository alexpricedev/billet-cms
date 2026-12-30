/**
 * Whether this CMS takes uploaded videos. Off unless explicitly `true`: video
 * files are large, and the site pays to store and serve them. YouTube and Vimeo
 * links need no switch.
 *
 * It decides what an editor is offered, never what is stored: with it off, a
 * video already on a page stays there and the site goes on playing it.
 *
 * Read at call time rather than module load: tests set this on the process.
 */
export const isVideoUploadsEnabled = (): boolean =>
  process.env.VIDEO_UPLOADS_ENABLED === "true";
