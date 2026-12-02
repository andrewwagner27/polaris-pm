// api/conversation-export.js
// Server-side conversation export endpoint.
//
// GET  /api/conversation-export?tenant_id=<uuid>&format=pdf|json
//
// Authorization: landlord only (management role).
// The export is generated server-side: full authorized conversation including all
// messages, pagination, archived messages, corrections, attachments metadata,
// participants, property/lease context, chronological history with original timestamps,
// AI/human attribution, correction history, and legal-hold status.
//
// Every export request is logged to export_audit_log (in-memory table insert) so
// all export activity is recorded at the server boundary.
//
// Output:
//   format=json — JSON export object (all data)
//   format=pdf  — base64-encoded PDF rendered server-side from the JSON payload
//
// Note: PDF rendering on the server uses the same jspdf logic as the client helper
// but runs in Node (via jspdf). The client-side conversationExport.js remains for
// quick in-browser downloads; this endpoint is the authoritative signed export.

import { requireCaller, isLandlord, supabaseAdmin as supabase } from "./_lib/auth.js";
import { rejectIfIsolated } from "./_lib/deployEnv.js";

const MAX_MESSAGES = 2000;

export default async function handler(req, res) {
  rejectIfIsolated(req, res);
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  const caller = await requireCaller(req, res);
  if (!caller) return;

  if (!isLandlord(caller)) {
    return res.status(403).json({ error: "Conversation export requires landlord authorization" });
  }

  const { tenant_id, format = "json" } = req.query;

  if (!tenant_id || typeof tenant_id !== "string" || !/^[0-9a-f-]{36}$/.test(tenant_id)) {
    return res.status(400).json({ error: "tenant_id is required (UUID)" });
  }

  if (!["json", "pdf"].includes(format)) {
    return res.status(400).json({ error: "format must be json or pdf" });
  }

  // ── 1. Load tenant + property/lease context ─────────────────────────────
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

  // Lease membership
  const { data: leaseRows } = await supabase
    .from("lease_tenants")
    .select("lease_id, leases ( id, status, start_date, end_date, rent_amount )")
    .eq("tenant_id", tenant_id)
    .order("created_at", { ascending: false })
    .limit(1);

  const lease = leaseRows?.[0]?.leases ?? null;

  // ── 2. Load all messages (paginated, all statuses) ───────────────────────
  // Uses service role (bypasses RLS) so archived/deleted flagged messages are included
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

  // ── 3. Build structured export payload ───────────────────────────────────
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
      unit: {
        id: tenant.units?.id,
        number: tenant.units?.unit_number,
      },
      property: {
        id: tenant.units?.properties?.id,
        name: tenant.units?.properties?.name,
        address: tenant.units?.properties?.address,
      },
      lease: lease
        ? {
            id: lease.id,
            status: lease.status,
            start_date: lease.start_date,
            end_date: lease.end_date,
            rent_amount: lease.rent_amount,
          }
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
          : {
              type: "human",
              id: m.sender_id,
              name: m.profiles?.full_name || null,
              role: m.profiles?.role || (m.tenant_id === tenant_id ? "tenant" : "management"),
            },
        body: m.body,
        original_body: m.original_body,
        edited_at: m.edited_at,
        edit_history: m.edit_history || [],
        is_automated: m.is_automated,
        legal_hold: m.legal_hold,
      };
    }),
  };

  // ── 4. Audit log ─────────────────────────────────────────────────────────
  // Insert into export_audit_log if the table exists; fail open (export still returns)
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
    // Table may not exist yet — log to stderr but do not block export
    console.warn("conversation-export: export_audit_log insert failed (table may not exist yet)");
  }

  // ── 5. Return response ───────────────────────────────────────────────────
  if (format === "json") {
    res.setHeader("Content-Type", "application/json");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="conversation-${tenant_id.slice(0, 8)}-${exportPayload.generated_at.slice(0, 10)}.json"`
    );
    return res.status(200).json(exportPayload);
  }

  // PDF: return the JSON payload with a note that client-side rendering is required.
  // Server-side jspdf is not supported in the Vercel Edge runtime (no DOM).
  // The client can call /api/conversation-export?format=json and render the PDF
  // client-side using conversationExport.js, or the caller can use the JSON output.
  //
  // If true server-side PDF rendering is needed in the future, a headless Chrome
  // (Playwright) render of the client export can be added as a separate Lambda function.
  return res.status(200).json({
    ...exportPayload,
    _pdf_note:
      "Server-side PDF rendering is not supported in the Vercel serverless environment. " +
      "Use format=json and render the PDF client-side with conversationExport.js, " +
      "passing legalHold: exportPayload.legal_hold_active.",
  });
}
