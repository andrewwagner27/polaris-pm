// Where a tenant is with their portal account. Opening the invitation already creates the login (tenants.user_id),
// so user_id alone doesn't mean they finished setting up.
//   "registered" | "unfinished" (opened the invitation, setup not completed) | "invited" | "none"
import { peekPageState, writePageState, pageEpoch } from "./pageState.js";

export function portalStatus(tenant, unfinishedIds) {
  if (tenant?.user_id) return unfinishedIds?.has?.(tenant.id) ? "unfinished" : "registered";
  return tenant?.invite_sent_at ? "invited" : "none";
}

const KEY = "portal.unfinished";
export const lastUnfinished = () => peekPageState(KEY) || new Set();

// Ids of tenants who opened their invitation but never finished. If it can't be read, the last known answer is kept.
export async function fetchUnfinished(client) {
  const born = pageEpoch();
  const { data, error } = await client.functions.invoke("invite-tenant", { body: { action: "setup_status" } });
  if (error || !Array.isArray(data?.unfinished)) return lastUnfinished();
  const ids = new Set(data.unfinished);
  writePageState(KEY, ids, born);
  return ids;
}
