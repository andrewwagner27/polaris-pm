// api/_lib/aiLimit.js
// A limit on assistant answers per tenant (F-25). Every run of the assistant writes one reply, so replies are counted.
// Emergencies never reach this check. If the count can't be read, the tenant is answered.
import { AI_ASSISTANT_NAME } from "./aiSafety.js";

export const REPLIES_PER_HOUR = 20, REPLIES_PER_DAY = 80;
export const LIMIT_NOTICE = "I've answered a lot of messages in a short time, so I'm pausing for a while. Your messages are saved and management can read them. If someone is in danger, call 911.";

// True when the assistant must stay quiet for now. Says so once, only to the tenant who wrote. After that the message is
// left unanswered on purpose, so the morning e-mail lists it for the owner.
export async function limitReached(db, { tenantId, userId, leaseId = null, now = Date.now() }) {
  const { over, told } = await overReplyLimit(db, tenantId, now);
  if (over && !told) {
    const { error } = await db.from("messages").insert({ sender_id: null, recipient_id: userId, tenant_id: tenantId, body: LIMIT_NOTICE, read: false, agent_name: AI_ASSISTANT_NAME, agent_photo: null, ...(leaseId ? { lease_id: leaseId } : {}) });
    if (error) console.error("[ai-limit] notice not saved:", error.message);
  }
  return over;
}

export async function overReplyLimit(db, tenantId, now = Date.now()) {
  try {
    const { data, error } = await db.from("messages").select("created_at, body").eq("tenant_id", tenantId).eq("agent_name", AI_ASSISTANT_NAME)
      .gte("created_at", new Date(now - 864e5).toISOString()).order("created_at", { ascending: false }).limit(REPLIES_PER_DAY);
    if (error) throw new Error(error.message);
    const hour = data.filter((m) => new Date(m.created_at).getTime() >= now - 36e5);
    return { over: hour.length >= REPLIES_PER_HOUR || data.length >= REPLIES_PER_DAY, told: data[0]?.body === LIMIT_NOTICE };
  } catch (e) {
    console.error("[ai-limit] count failed:", e?.message || e);
    return { over: false, told: false };
  }
}
