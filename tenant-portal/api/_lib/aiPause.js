// api/_lib/aiPause.js
// "Pause AI" in the landlord's Messages page. A row in public.ai_pauses for a tenant means management is handling that
// conversation: the assistant writes nothing in it (a shared lease has one row per person on it). Tenant messages are
// still stored, logged and alerted, and a life-safety message still gets the fixed 911 guidance.
// Never throws. A missing table (migration not applied) or a failed read counts as "not paused": the tenant is answered.
export async function isAiPaused(db, tenantId) {
  if (!tenantId) return false;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const { data, error } = await db.from("ai_pauses").select("tenant_id").eq("tenant_id", tenantId).maybeSingle();
      if (!error) return data?.tenant_id === tenantId;
      if (["42P01", "PGRST205"].includes(error.code)) return false;
      console.error(`[ai-pause] read failed (attempt ${attempt}):`, error.message || error);
    } catch (e) { console.error(`[ai-pause] read failed (attempt ${attempt}):`, e?.message || e); }
  }
  return false;
}
