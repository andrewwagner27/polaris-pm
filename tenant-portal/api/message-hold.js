// api/message-hold.js
// Server-side per-message legal hold toggle.
//
// POST /api/message-hold
//   Body: { message_id: uuid, hold: boolean, reason?: string }
//
// Authorization: landlord only.
// Sets legal_hold = hold on the specified message row via service role (bypasses RLS),
// then logs the action. This is the authoritative path for changing per-message hold state.
//
// The UI in LandlordMessages.jsx calls this endpoint instead of doing a direct
// client-side UPDATE, so hold changes are enforced at the server boundary regardless
// of RLS configuration.
//
// When migration 0003 is not applied, returns 503 (table probe fails gracefully).

import { requireCaller, isLandlord, supabaseAdmin as supabase } from "./_lib/auth.js";
import { rejectIfIsolated } from "./_lib/deployEnv.js";

export default async function handler(req, res) {
  rejectIfIsolated(req, res);

  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const caller = await requireCaller(req, res);
  if (!caller) return;

  if (!isLandlord(caller)) {
    return res.status(403).json({ error: "Message holds require landlord authorization" });
  }

  const { message_id, hold, reason } = req.body || {};

  if (!message_id || !/^[0-9a-f-]{36}$/.test(message_id)) {
    return res.status(400).json({ error: "message_id is required (UUID)" });
  }
  if (typeof hold !== "boolean") {
    return res.status(400).json({ error: "hold must be boolean" });
  }

  // Probe for legal_hold column (migration 0003 required)
  const { error: probeErr } = await supabase
    .from("messages")
    .select("legal_hold")
    .limit(1);

  if (probeErr?.code === "42703") {
    return res.status(503).json({
      error: "legal_hold column not yet available",
      migration_required: "0003_message_integrity.sql",
    });
  }

  // Confirm message exists
  const { data: msg, error: fetchErr } = await supabase
    .from("messages")
    .select("id, legal_hold, tenant_id")
    .eq("id", message_id)
    .maybeSingle();

  if (fetchErr || !msg) {
    return res.status(404).json({ error: "Message not found" });
  }

  if (msg.legal_hold === hold) {
    return res.status(200).json({ message_id, hold, unchanged: true });
  }

  const { error: updateErr } = await supabase
    .from("messages")
    .update({ legal_hold: hold })
    .eq("id", message_id);

  if (updateErr) {
    // Trigger will raise an exception if body modification is blocked (not applicable here
    // since we're only changing legal_hold, not body), but surface any DB error clearly.
    console.error("message-hold update error", updateErr);
    return res.status(500).json({ error: "Failed to update message hold", detail: updateErr.message });
  }

  // Audit log (fail open — table may not exist)
  try {
    await supabase.from("export_audit_log").insert({
      exported_by: caller.user.id,
      tenant_id: msg.tenant_id,
      format: hold ? "hold_placed" : "hold_released",
      message_count: 1,
      legal_hold_active: hold,
      exported_at: new Date().toISOString(),
      notes: reason || null,
    });
  } catch {
    // ignore
  }

  return res.status(200).json({
    message_id,
    hold,
    changed: true,
    changed_by: caller.user.id,
    changed_at: new Date().toISOString(),
  });
}
