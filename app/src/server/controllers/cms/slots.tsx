import type { BunRequest } from "bun";
import { getSessionContext, requireAuth } from "../../middleware/auth";
import { listSlotStates, listSlots } from "../../services/content";
import { createCsrfToken } from "../../services/csrf";
import { SlotsList } from "../../templates/cms/slots";
import { redirect, render } from "../../utils/response";

export const slots = {
  /** Shared content: every slot the site still declares, in its order. */
  async index(req: BunRequest): Promise<Response> {
    const authRedirect = await requireAuth(req);
    if (authRedirect) return authRedirect;

    const ctx = await getSessionContext(req);
    if (!ctx.user || !ctx.sessionId) return redirect("/sign-in");

    const [all, states, navCsrfToken] = await Promise.all([
      listSlots(),
      listSlotStates(),
      createCsrfToken(ctx.sessionId, "POST", "/auth/logout"),
    ]);

    return render(
      <SlotsList
        user={ctx.user}
        navCsrfToken={navCsrfToken}
        slots={all.filter((slot) => slot.removedAt === null)}
        states={states}
      />,
    );
  },
};
