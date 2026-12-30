import type { FieldMetadata } from "@alexpricedev/billet-cms/contract";
import {
  type VideoLibrary,
  videoOption,
} from "../../components/cms/video-upload";
import { takesVideoUploads } from "../../services/content/screens";
import { createCsrfToken } from "../../services/csrf";
import { listVideos } from "../../services/videos";
import { isVideoUploadsEnabled } from "../../services/videos/config";

/**
 * What a form needs for its upload controls, or `undefined` when none of its
 * fields takes an upload or this CMS has uploads off: the form then costs no
 * query and ships no script.
 */
export const loadVideoLibrary = async (
  sessionId: string,
  fields: readonly FieldMetadata[],
): Promise<VideoLibrary | undefined> => {
  if (!isVideoUploadsEnabled() || !takesVideoUploads(fields)) return undefined;
  const [videos, uploadCsrfToken, captionsCsrfToken] = await Promise.all([
    listVideos(),
    createCsrfToken(sessionId, "POST", "/cms/videos/upload"),
    createCsrfToken(sessionId, "POST", "/cms/videos/captions"),
  ]);
  return {
    options: videos.map(videoOption),
    uploadCsrfToken,
    captionsCsrfToken,
  };
};
