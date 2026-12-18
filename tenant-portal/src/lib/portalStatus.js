// Where a tenant is with their portal account. Opening the invitation already creates the login (tenants.user_id),
// so user_id alone doesn't mean they finished setting up.
//   "registered" | "unfinished" (opened the invitation, setup not completed) | "invited" | "none"
import { peekPageState, writePageState, pageEpoch } from "./pageState.js";

export function portalStatus(tenant, unfinishedIds) {
  if (tenant?.user_id) {
    const progress = unfinishedIds?.get?.(tenant.id);
    return (progress && typeof progress === "object" ? progress.unfinished : unfinishedIds?.has?.(tenant.id)) ? "unfinished" : "registered";
  }
  return tenant?.invite_sent_at ? "invited" : "none";
}

const KEY = "portal.unfinished";
export const lastUnfinished = () => peekPageState(KEY) || new Map();

// Ids of tenants who opened their invitation but never finished. If it can't be read, the last known answer is kept.
export async function fetchUnfinished(client) {
  const born = pageEpoch();
  const { data, error } = await client.functions.invoke("invite-tenant", { body: { action: "setup_status" } });
  if (error || !Array.isArray(data?.unfinished)) return lastUnfinished();
  const ids = new Map(data.unfinished.map(id => [id, { unfinished: true, stage: data.stages?.[id] }]));
  for (const [id, bankStage] of Object.entries(data.bankStages || {})) {
    ids.set(id, { unfinished: false, ...ids.get(id), bankStage });
  }
  for (const [id, bank] of Object.entries(data.banks || {})) {
    ids.set(id, { unfinished: false, ...ids.get(id), bank });
  }
  writePageState(KEY, ids, born);
  return ids;
}

export function unfinishedSetupLabel(unfinished, tenantId) {
  const stage = unfinished?.get?.(tenantId)?.stage;
  if (!stage) return "Setup not finished";
  return "Next step: " + (stage === "All set" ? "Finish setup" : stage);
}

// A tenant's linked bank: { name, last4 }, null when there is none, undefined while it isn't known (never shown as "no
// bank"). It comes from the server because only the tenant can read their own saved accounts.
export function linkedBank(progress, tenant) {
  if (!tenant?.user_id) return null;   // no login yet, so nothing can be linked
  return progress?.get?.(tenant.id)?.bank;
}

const BANK_STAGE_LABELS = {
  bank_collection: "Bank connection started",
  collection_closed: "Bank connection closed before completion",
  collection_failed: "Bank connection failed",
  confirmation_failed: "Bank authorization failed",
  verification_pending: "Bank verification pending at last check",
  verification_failed: "Bank verification failed",
  save_failed: "Bank verified, but Modus could not save it",
};

export function bankSetupLabel(progress, tenantId) {
  return BANK_STAGE_LABELS[progress?.get?.(tenantId)?.bankStage] || null;
}
