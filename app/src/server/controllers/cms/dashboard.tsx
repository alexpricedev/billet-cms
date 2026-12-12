import { firstScreenPath } from "../../components/nav";
import { declaredScreens } from "../../services/content/screens";
import { redirect } from "../../utils/response";

/**
 * `/cms`, the address everything that means "the CMS" sends people to. The
 * front of the CMS is the first screen the sidebar shows — the Pages tree on
 * any site that declares a page type — and that route does the sign-in check.
 */
export const dashboard = {
  async index(): Promise<Response> {
    return redirect(firstScreenPath(await declaredScreens()));
  },
};
