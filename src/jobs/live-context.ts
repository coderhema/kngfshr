import { AsyncLocalStorage } from "node:async_hooks";

import type { OpportunityQuery } from "../opportunities/types.js";
import type { AvatureReader } from "./avature.js";

/** The ask in flight, so a board fetch can use its keyword and place. */
export interface LiveContext {
  query: OpportunityQuery;
  reader: AvatureReader | null;
}

const storage = new AsyncLocalStorage<LiveContext>();

export function withLiveContext<T>(context: LiveContext, work: () => Promise<T>): Promise<T> {
  return storage.run(context, work);
}

export function liveContext(): LiveContext | null {
  return storage.getStore() ?? null;
}
