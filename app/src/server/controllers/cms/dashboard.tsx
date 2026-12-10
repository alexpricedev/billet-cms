import { redirect } from "../../utils/response";

/**
 * `/cms`, the address everything that means "the CMS" sends people to. The
 * front of the CMS is the Pages tree, which holds every page and, under
 * Site-wide, every slot; that route does the sign-in check.
 */
export const dashboard = {
  index(): Response {
    return redirect("/cms/pages");
  },
};
