// Which addresses the CMS's own pages may load images from. The security policy
// (`./security-headers`) and the Media screens' warning both read this, so what
// is allowed and what an editor is told can't disagree.

import { appOrigin } from "./app-url";
import { httpOrigin } from "./http-origin";

/**
 * The image source the media bucket adds to `img-src`, when one is configured.
 *
 * Read per call rather than fixed at module load because the CMS tests set
 * `MEDIA_PUBLIC_BASE_URL` on the process rather than in a .env file. It is held
 * to the shared http(s)-origin rule (`./http-origin`), so a bare host, a
 * relative path or a non-http scheme contributes nothing rather than breaking
 * the header.
 */
export const mediaImageOrigin = (): string | null =>
  httpOrigin(process.env.MEDIA_PUBLIC_BASE_URL);

/**
 * Whether the policy lets the CMS show the image at `url`. A relative URL is on
 * the CMS's own origin, which is always allowed.
 */
export const canShowImage = (url: string): boolean => {
  const self = appOrigin();
  try {
    const { origin } = new URL(url, self);
    return origin === self || origin === mediaImageOrigin();
  } catch {
    return false;
  }
};
