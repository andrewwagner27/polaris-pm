// api/conversation-hold.js
// Conversation-level legal hold management.
//
// POST /api/conversation-hold
//   Body: { action: "place"|"release", tenant_id: uuid, reason: string,
//            release_hold_id?: uuid (required for release) }
//
// GET  /api/conversation-hold?tenant_id=<uuid>
//   Returns: { active_hold: object|null, history: [...] }
//
// Authorization: landlord only. No tenant can place or release a hold.
// The hold state is authoritative at the server — not a mutable boolean field.
//
// A conversation hold means ALL messages for that tenant are considered held.
// Placing a hold does NOT require migration 0004 to be applied yet — the endpoint
// probes for the conversation_holds table and returns a clear error if absent.

import { requireCaller, isLandlord, supabaseAdmin as supabase } from "./_lib/auth.js";
import { rejectIfIsolated } from "./_lib/deployEnv.js";

export default async function handler(req, res) {
  rejectIfIsolated(req, res);

  const caller = await requireCaller(req, res);
  if (!caller) return;

  if (!isLandlord(caller)) {
    return res.status(403).json({ error: "Conversation holds require landlord authorization" });
  }

  if (req.method === "GET") {
    return handleGet(req, res, caller);
  }
  if (req.method === "POST") {
    return handlePost(req, res, caller);
  }
  return res.status(405).json({ error: "Method not allowed" });
}

async function handleGet(req, res, caller) {
  const { tenant_id } = req.query;
  if (!tenant_id || !/^[0-9a-f-]{36}$/.test(tenant_id)) {
    return res.status(400).json({ error: "tenant_id is required (UUID)" });
  }

  // Probe for table existence (migration 0004 may not be applied yet)
  const { error: probeErr } = await supabase
    .from("conversation_holds")
    .select("id")
    .limit(1);

  if (probeErr?.code === "42P01") {
    return res.status(503).json({
      error: "conversation_holds table not yet available",
      migration_required: "0004_conversation_holds.sql",
    });
  }

  const { data: history, error } = await supabase
    .from("conversation_holds")
    .select("*")
    .eq("tenant_id", tenant_id)
    .order("placed_at", { ascending: false });

  if (error) {
    console.error("conversation-hold GET error", error);
    return res.status(500).json({ error: "Failed to load hold history" });
  }

  const activeHold = (history || []).find((h) => h.released_at === null) ?? null;

  return res.status(200).json({ active_hold: activeHold, history: history || [] });
}

async function handlePost(req, res, caller) {
  const { action, tenant_id, reason, release_hold_id } = req.body || {};

  if (!["place", "release"].includes(action)) {
    return res.status(400).json({ error: "action must be 'place' or 'release'" });
  }
  if (!tenant_id || !/^[0-9a-f-]{36}$/.test(tenant_id)) {
    return res.status(400).json({ error: "tenant_id is required (UUID)" });
  }
  if (!reason || typeof reason !== "string" || reason.trim().length < 10) {
    return res.status(400).json({ error: "reason is required (at least 10 characters)" });
  }

  // Probe table
  const { error: probeErr } = await supabase
    .from("conversation_holds")
    .select("id")
    .limit(1);

  if (probeErr?.code === "42P01") {
    return res.status(503).json({
      error: "conversation_holds table not yet available",
      migration_required: "0004_conversation_holds.sql",
    });
  }

  if (action === "place") {
    // Check no active hold already exists
    const { data: existing } = await supabase
      .from("conversation_holds")
      .select("id, placed_at")
      .eq("tenant_id", tenant_id)
      .is("released_at", null)
      .maybeSingle();

    if (existing) {
      return res.status(409).json({
        error: "An active conversation hold already exists for this tenant",
        existing_hold_id: existing.id,
        placed_at: existing.placed_at,
      });
    }

    const { data: hold, error: insertErr } = await supabase
      .from("conversation_holds")
      .insert({
        tenant_id,
        placed_by: caller.user.id,
        scope: "all_messages",
        reason: reason.trim(),
      })
      .select()
      .single();

    if (insertErr) {
      console.error("conversation-hold place error", insertErr);
      return res.status(500).json({ error: "Failed to place conversation hold" });
    }

    return res.status(201).json({ hold, message: "Conversation hold placed successfully" });
  }

  // action === "release"
  if (!release_hold_id || !/^[0-9a-f-]{36}$/.test(release_hold_id)) {
    return res.status(400).json({ error: "release_hold_id is required for release action" });
  }

  // Confirm the hold being released is active
  const { data: targetHold } = await supabase
    .from("conversation_holds")
    .select("id, tenant_id, placed_at, released_at")
    .eq("id", release_hold_id)
    .maybeSingle();

  if (!targetHold) {
    return res.status(404).json({ error: "Hold not found" });
  }
  if (targetHold.tenant_id !== tenant_id) {
    return res.status(400).json({ error: "Hold does not belong to the specified tenant" });
  }
  if (targetHold.released_at !== null) {
    return res.status(409).json({ error: "Hold has already been released" });
  }

  // Update the hold row to mark it released
  const now = new Date().toISOString();
  const { data: released, error: releaseErr } = await supabase
    .from("conversation_holds")
    .update({
      released_by: caller.user.id,
      released_at: now,
      release_reason: reason.trim(),
      release_hold_id,
    })
    .eq("id", release_hold_id)
    .select()
    .single();

  if (releaseErr) {
    console.error("conversation-hold release error", releaseErr);
    return res.status(500).json({ error: "Failed to release conversation hold" });
  }

  return res.status(200).json({ hold: released, message: "Conversation hold released" });
}
