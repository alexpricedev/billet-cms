import { redirect } from "../../utils/response";

/**
 * `/cms`, the address everything that means "the CMS" sends people to,
 * including a finished sign-in. It opens on Drafts, which lists what is waiting
 * for Publish on every site, and that route does the sign-in check.
 */
export const dashboard = {
  index(): Response {
    return redirect("/cms/drafts");
  },
};
