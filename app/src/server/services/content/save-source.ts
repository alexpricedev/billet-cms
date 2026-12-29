/**
 * Which connected app is saving, when one is.
 *
 * The MCP tools call the same functions the CMS's forms do, and every save ends
 * in `createRevision`. The MCP handler names its app here once and
 * `createRevision` reads it, so a new tool or a new kind of content can't
 * forget to say where it came from. Outside an MCP request there is no app, and
 * a person saved.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const connector = new AsyncLocalStorage<string>();

/** Run `work` with every revision it saves marked as this app's. */
export const savingThrough = <T>(name: string, work: () => T): T =>
  connector.run(name, work);

/** The app saving now, or `null` when a person is. */
export const currentConnector = (): string | null =>
  connector.getStore() ?? null;
