// api/admin.js
// Consolidated admin handler: dispatch-vendor, integrations-status, send-email,
// conversation-export, conversation-hold, message-hold.
//
// Routing (via vercel.json rewrite):
//   POST /api/dispatch-vendor           → ?_route=dispatch-vendor
//   GET  /api/integrations-status       → ?_route=integrations-status
//   POST /api/send-email                → ?_route=send-email
//   GET  /api/conversation-export       → ?_route=conversation-export
//   GET  /api/conversation-hold         → ?_route=conversation-hold
//   POST /api/conversation-hold         → ?_route=conversation-hold
//   POST /api/message-hold              → ?_route=message-hold
//
//   POST /api/reconcile-payment         → ?_route=reconcile-payment
//
// All routes require a valid landlord session.

/* global process */
import { rejectIfIsolated } from "./_lib/deployEnv.js";
import { ownerSmsCheck } from "./_lib/ownerSmsCheck.js";
import { requireCaller, isLandlord, supabaseAdmin as supabase } from "./_lib/auth.js";
import { dispatchVendor } from "./_lib/dispatchVendor.js";
import { twilioConfigured } from "./_lib/sms.js";
import { sendEmail, normalizeRecipients } from "./_lib/email.js";
import { parseEmailList } from "../src/lib/emailSafety.js";
import { reviewOpenPayment } from "./_lib/paymentReconcile.js";

const MAX_RECIPIENTS = 10;
const MAX_HTML = 200_000;
const MAX_MESSAGES = 2000;

// ── dispatch-vendor ───────────────────────────────────────────────────────

async function handleDispatchVendor(req, res) {
  if (req.method !== "POST") return res.status(405).end();

  const caller = await requireCaller(req, res);
  if (!caller) return;
  if (!isLandlord(caller)) return res.status(403).json({ error: "Landlord access required" });

  const { ticket_id, description, unit, property } = req.body || {};
  if (!ticket_id) return res.status(400).json({ error: "ticket_id required" });

  try {
    const result = await dispatchVendor({ ticket_id, description, unit, property });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error("dispatch-vendor error:", err.message);
    return res.status(500).json({ error: err.message });
  }
}

// ── integrations-status ───────────────────────────────────────────────────

async function handleIntegrationsStatus(req, res) {
  if (req.method !== "GET") return res.status(405).end();

  const caller = await requireCaller(req, res);
  if (!caller) return;
  if (!isLandlord(caller)) return res.status(403).json({ error: "Landlord access required" });

  const env = process.env;

  return res.status(200).json({
    twilio:     twilioConfigured(env),
    resend:     !!String(env.RESEND_API_KEY || "").trim(),
    stripe:     !!(env.STRIPE_SECRET_KEY && env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY),
    plaid:      !!(env.PLAID_CLIENT_ID && env.PLAID_SECRET),
    quickbooks: !!(env.QUICKBOOKS_CLIENT_ID && env.QUICKBOOKS_CLIENT_SECRET),
  });
}

// ── send-email ────────────────────────────────────────────────────────────

async function handleSendEmail(req, res) {
  if (req.method !== "POST") return res.status(405).end();

  const caller = await requireCaller(req, res);
  if (!caller) return;
  if (!isLandlord(caller)) return res.status(403).json({ error: "Landlord access required" });

  const { to, subject, html } = req.body || {};
  const { valid, invalid } = parseEmailList(normalizeRecipients(to));

  if (!valid.length || invalid.length || typeof subject !== "string" || !subject.trim() || typeof html !== "string" || !html) {
    return res.status(400).json({ error: "A valid recipient, subject and html are required" });
  }
  if (valid.length > MAX_RECIPIENTS || html.length > MAX_HTML) return res.status(413).json({ error: "Email too large" });

  const { ok, status, data, error } = await sendEmail({ to: valid, subject, html });

  if (!ok) {
    console.error("[send-email] failed:", error);
    return res.status(status && status >= 400 ? status : 502).json({ error: error || "Email failed" });
  }

  return res.status(200).json({ success: true, id: data?.id ?? null });
}

// ── reconcile-payment ─────────────────────────────────────────────────────
// An unconfirmed rent payment on one of the caller's own properties: check it with Stripe, or release it by hand.

async function handleReconcilePayment(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  const caller = await requireCaller(req, res);
  if (!caller) return;
  if (!isLandlord(caller)) return res.status(403).json({ error: "Landlord access required" });
  const { token, action, note } = req.body || {};
  const r = await reviewOpenPayment({ db: supabase, ownerId: caller.user.id, token, action, note, secretKey: process.env.STRIPE_SECRET_KEY });
  return res.status(r.status).json(r.body);
}

// ── conversation-export ───────────────────────────────────────────────────

async function handleConversationExport(req, res, caller) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  const { tenant_id, format = "json" } = req.query;

  if (!tenant_id || typeof tenant_id !== "string" || !/^[0-9a-f-]{36}$/.test(tenant_id)) {
    return res.status(400).json({ error: "tenant_id is required (UUID)" });
  }
  if (!["json", "pdf"].includes(format)) {
    return res.status(400).json({ error: "format must be json or pdf" });
  }

  const { data: tenant, error: tenantErr } = await supabase
    .from("tenants")
    .select(`
      id, name, email, phone, move_in_date, move_out_date,
      units ( id, unit_number, property_id,
        properties ( id, name, address )
      )
    `)
    .eq("id", tenant_id)
    .maybeSingle();

  if (tenantErr || !tenant) {
    return res.status(404).json({ error: "Tenant not found" });
  }

  const { data: leaseRows } = await supabase
    .from("lease_tenants")
    .select("lease_id, leases ( id, status, start_date, end_date, rent_amount )")
    .eq("tenant_id", tenant_id)
    .order("created_at", { ascending: false })
    .limit(1);

  const lease = leaseRows?.[0]?.leases ?? null;

  const { data: messages, error: msgErr } = await supabase
    .from("messages")
    .select(`
      id, created_at, body, original_body, edited_at, edited_by,
      edit_history, is_automated, legal_hold, delivered_at,
      sender_id, agent_name, tenant_id,
      profiles:sender_id ( id, full_name, role )
    `)
    .eq("tenant_id", tenant_id)
    .order("created_at", { ascending: true })
    .limit(MAX_MESSAGES);

  if (msgErr) {
    console.error("conversation-export: message query error", msgErr);
    return res.status(500).json({ error: "Failed to load messages" });
  }

  const anyLegalHold = (messages || []).some((m) => m.legal_hold);

  const exportPayload = {
    export_version: "1.0",
    generated_at: new Date().toISOString(),
    generated_by: caller.user.email || caller.user.id,
    conversation: {
      tenant: {
        id: tenant.id,
        name: tenant.name,
        email: tenant.email,
        move_in_date: tenant.move_in_date,
        move_out_date: tenant.move_out_date,
      },
      unit: { id: tenant.units?.id, number: tenant.units?.unit_number },
      property: {
        id: tenant.units?.properties?.id,
        name: tenant.units?.properties?.name,
        address: tenant.units?.properties?.address,
      },
      lease: lease
        ? { id: lease.id, status: lease.status, start_date: lease.start_date, end_date: lease.end_date, rent_amount: lease.rent_amount }
        : null,
    },
    legal_hold_active: anyLegalHold,
    message_count: (messages || []).length,
    messages: (messages || []).map((m) => {
      const isAI = m.sender_id === null || !!m.agent_name;
      return {
        id: m.id,
        created_at: m.created_at,
        delivered_at: m.delivered_at,
        sender: isAI
          ? { type: "ai", agent_name: m.agent_name || "Modus AI" }
          : { type: "human", id: m.sender_id, name: m.profiles?.full_name || null, role: m.profiles?.role || (m.tenant_id === tenant_id ? "tenant" : "management") },
        body: m.body,
        original_body: m.original_body,
        edited_at: m.edited_at,
        edit_history: m.edit_history || [],
        is_automated: m.is_automated,
        legal_hold: m.legal_hold,
      };
    }),
  };

  try {
    await supabase.from("export_audit_log").insert({
      exported_by: caller.user.id,
      tenant_id,
      format,
      message_count: exportPayload.message_count,
      legal_hold_active: anyLegalHold,
      exported_at: exportPayload.generated_at,
    });
  } catch {
    console.warn("conversation-export: export_audit_log insert failed (table may not exist yet)");
  }

  if (format === "json") {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Content-Disposition", `attachment; filename="conversation-${tenant_id.slice(0, 8)}-${exportPayload.generated_at.slice(0, 10)}.json"`);
    return res.status(200).json(exportPayload);
  }

  return res.status(200).json({
    ...exportPayload,
    _pdf_note:
      "Server-side PDF rendering is not supported in the Vercel serverless environment. " +
      "Use format=json and render the PDF client-side with conversationExport.js.",
  });
}

// ── conversation-hold ─────────────────────────────────────────────────────

async function handleConversationHold(req, res, caller) {
  if (req.method === "GET") {
    const { tenant_id } = req.query;
    if (!tenant_id || !/^[0-9a-f-]{36}$/.test(tenant_id)) {
      return res.status(400).json({ error: "tenant_id is required (UUID)" });
    }
    const { error: probeErr } = await supabase.from("conversation_holds").select("id").limit(1);
    if (probeErr?.code === "42P01" || probeErr?.code === "PGRST205") {   // PostgREST reports a missing table as PGRST205
      return res.status(503).json({ error: "conversation_holds table not yet available", migration_required: "0004_conversation_holds.sql" });
    }
    const { data: history, error } = await supabase
      .from("conversation_holds")
      .select("*")
      .eq("tenant_id", tenant_id)
      .order("placed_at", { ascending: false });
    if (error) return res.status(500).json({ error: "Failed to load hold history" });
    const activeHold = (history || []).find((h) => h.released_at === null) ?? null;
    return res.status(200).json({ active_hold: activeHold, history: history || [] });
  }

  if (req.method === "POST") {
    const { action, tenant_id, reason, release_hold_id } = req.body || {};
    if (!["place", "release"].includes(action)) return res.status(400).json({ error: "action must be 'place' or 'release'" });
    if (!tenant_id || !/^[0-9a-f-]{36}$/.test(tenant_id)) return res.status(400).json({ error: "tenant_id is required (UUID)" });
    if (!reason || typeof reason !== "string" || reason.trim().length < 10) return res.status(400).json({ error: "reason is required (at least 10 characters)" });

    const { error: probeErr } = await supabase.from("conversation_holds").select("id").limit(1);
    if (probeErr?.code === "42P01" || probeErr?.code === "PGRST205") {   // PostgREST reports a missing table as PGRST205
      return res.status(503).json({ error: "conversation_holds table not yet available", migration_required: "0004_conversation_holds.sql" });
    }

    if (action === "place") {
      const { data: existing } = await supabase
        .from("conversation_holds")
        .select("id, placed_at")
        .eq("tenant_id", tenant_id)
        .is("released_at", null)
        .maybeSingle();
      if (existing) return res.status(409).json({ error: "An active conversation hold already exists for this tenant", existing_hold_id: existing.id, placed_at: existing.placed_at });

      const { data: hold, error: insertErr } = await supabase
        .from("conversation_holds")
        .insert({ tenant_id, placed_by: caller.user.id, scope: "all_messages", reason: reason.trim() })
        .select().single();
      if (insertErr) return res.status(500).json({ error: "Failed to place conversation hold" });
      return res.status(201).json({ hold, message: "Conversation hold placed successfully" });
    }

    if (!release_hold_id || !/^[0-9a-f-]{36}$/.test(release_hold_id)) return res.status(400).json({ error: "release_hold_id is required for release action" });
    const { data: targetHold } = await supabase.from("conversation_holds").select("id, tenant_id, placed_at, released_at").eq("id", release_hold_id).maybeSingle();
    if (!targetHold) return res.status(404).json({ error: "Hold not found" });
    if (targetHold.tenant_id !== tenant_id) return res.status(400).json({ error: "Hold does not belong to the specified tenant" });
    if (targetHold.released_at !== null) return res.status(409).json({ error: "Hold has already been released" });

    const now = new Date().toISOString();
    const { data: released, error: releaseErr } = await supabase
      .from("conversation_holds")
      .update({ released_by: caller.user.id, released_at: now, release_reason: reason.trim(), release_hold_id })
      .eq("id", release_hold_id)
      .select().single();
    if (releaseErr) return res.status(500).json({ error: "Failed to release conversation hold" });
    return res.status(200).json({ hold: released, message: "Conversation hold released" });
  }

  return res.status(405).json({ error: "Method not allowed" });
}

// ── message-hold ──────────────────────────────────────────────────────────

async function handleMessageHold(req, res, caller) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const { message_id, hold, reason } = req.body || {};
  if (!message_id || !/^[0-9a-f-]{36}$/.test(message_id)) return res.status(400).json({ error: "message_id is required (UUID)" });
  if (typeof hold !== "boolean") return res.status(400).json({ error: "hold must be boolean" });

  const { error: probeErr } = await supabase.from("messages").select("legal_hold").limit(1);
  if (probeErr?.code === "42703") {
    return res.status(503).json({ error: "legal_hold column not yet available", migration_required: "0003_message_integrity.sql" });
  }

  const { data: msg, error: fetchErr } = await supabase.from("messages").select("id, legal_hold, tenant_id").eq("id", message_id).maybeSingle();
  if (fetchErr || !msg) return res.status(404).json({ error: "Message not found" });
  if (msg.legal_hold === hold) return res.status(200).json({ message_id, hold, unchanged: true });

  const { error: updateErr } = await supabase.from("messages").update({ legal_hold: hold }).eq("id", message_id);
  if (updateErr) {
    console.error("message-hold update error", updateErr);
    return res.status(500).json({ error: "Failed to update message hold", detail: updateErr.message });
  }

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
  } catch { /* ignore */ }

  return res.status(200).json({ message_id, hold, changed: true, changed_by: caller.user.id, changed_at: new Date().toISOString() });
}

// ── main router ───────────────────────────────────────────────────────────

export default async function handler(req, res) {
  if (rejectIfIsolated(res)) return;

  const route = req.query?._route;
  if (route === "owner-sms-check") {
    const caller=await requireCaller(req,res);
    if(!caller) return;
    if(!isLandlord(caller)) return res.status(403).end();
    return ownerSmsCheck(req,res,caller.user.id,supabase,process.env);
  }

  // Routes that have their own auth checks
  if (route === "dispatch-vendor")     return handleDispatchVendor(req, res);
  if (route === "integrations-status") return handleIntegrationsStatus(req, res);
  if (route === "send-email")          return handleSendEmail(req, res);
  if (route === "reconcile-payment")   return handleReconcilePayment(req, res);

  // Routes that share a single auth check here
  if (route === "conversation-export" || route === "conversation-hold" || route === "message-hold") {
    const caller = await requireCaller(req, res);
    if (!caller) return;
    if (!isLandlord(caller)) return res.status(403).json({ error: "Landlord access required" });
    if (route === "conversation-export") return handleConversationExport(req, res, caller);
    if (route === "conversation-hold")   return handleConversationHold(req, res, caller);
    if (route === "message-hold")        return handleMessageHold(req, res, caller);
  }

  return res.status(404).json({ error: "Unknown admin route" });
}

// Named re-exports for tests that import the original file paths
export { handleSendEmail as sendEmailHandler, handleDispatchVendor as dispatchVendorHandler, handleIntegrationsStatus as integrationsStatusHandler };
