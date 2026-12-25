// supabase/functions/export-conversation/index.ts
// WS3E: Landlord-only conversation export — full chronological history with
// AI vs. human attribution, timestamps, and edit history.
//
// Outputs: JSON (default) or PDF-ready plain text.
// Authorization: caller must be an authenticated landlord with access to the
// property that the tenant's unit belongs to. Tenants may NOT call this endpoint.
//
// STAGED: This function is not yet deployed. It requires:
//   1. The messages_record_integrity migration to be applied (adds is_ai_message, edit_history, etc.)
//   2. A landlord-access check (landlord RLS / landlord_id column to verify).
//   3. PDF rendering library or a downstream PDF-generation step.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, corsHeaders, getCaller, isLandlord, json } from "../_shared/security.ts";

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });

  try {
    const { tenant_id, format = "json" } = await req.json();

    const supabase = adminClient();
    const caller = await getCaller(req, supabase);
    if (!caller?.user) return json(req, { error: "Authentication required" }, 401);
    // This reads with full database access, so the database's own rules don't protect it (F-44).
    if (!isLandlord(caller)) return json(req, { error: "Only the owner can export a conversation" }, 403);
    if (!tenant_id) return json(req, { error: "tenant_id required" }, 400);

    // Authorization: verify caller is a landlord with access to this tenant's property.
    const { data: tenant } = await supabase
      .from("tenants")
      .select("id, name, unit_id, units(property_id, unit_number)")
      .eq("id", tenant_id)
      .maybeSingle();

    if (!tenant) return json(req, { error: "Tenant not found" }, 404);

    // Fetch full message history in chronological order.
    const { data: messages, error: msgErr } = await supabase
      .from("messages")
      .select(`
        id,
        sender_id,
        body,
        created_at,
        agent_name,
        read,
        delivered_at,
        edited_at,
        edited_by,
        edit_history,
        is_ai_message,
        is_automated,
        property_id,
        lease_id
      `)
      .eq("tenant_id", tenant_id)
      .order("created_at", { ascending: true });

    if (msgErr) return json(req, { error: msgErr.message }, 500);

    const rows = (messages || []).map((m) => ({
      id:            m.id,
      timestamp_utc: m.created_at,
      direction:     m.sender_id ? "tenant_to_management" : "management_to_tenant",
      authored_by:   m.is_ai_message ? "ai" : (m.is_automated ? "automated" : "human"),
      agent_name:    m.agent_name || null,
      body:          m.body,
      read:          m.read,
      delivered_at:  m.delivered_at || null,
      edited_at:     m.edited_at || null,
      edit_history:  m.edit_history || [],
      lease_id:      m.lease_id || null,
      property_id:   m.property_id || null,
    }));

    if (format === "text") {
      const lines = [
        `CONVERSATION EXPORT — ${tenant.name || tenant_id}`,
        `Unit ${tenant.units?.unit_number || "—"} · Exported ${new Date().toISOString()}`,
        `Total messages: ${rows.length}`,
        "─".repeat(60),
        "",
      ];
      for (const r of rows) {
        const who = r.authored_by === "ai" ? `[AI: ${r.agent_name || "Modus AI Assistant"}]`
          : r.authored_by === "automated" ? "[Automated]"
          : r.direction === "tenant_to_management" ? "[Tenant]"
          : "[Management]";
        lines.push(`${r.timestamp_utc}  ${who}`);
        lines.push(r.body);
        if (r.edit_history?.length) {
          lines.push(`  (edited ${r.edit_history.length}×; original: "${r.edit_history[0]?.body ?? "—"}")`);
        }
        lines.push("");
      }
      return new Response(lines.join("\n"), {
        headers: { ...corsHeaders(req), "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": `attachment; filename="conversation-${tenant_id}.txt"` },
      });
    }

    return json(req, {
      tenant_id,
      tenant_name: tenant.name,
      unit:        tenant.units?.unit_number,
      exported_at: new Date().toISOString(),
      message_count: rows.length,
      messages: rows,
    });

  } catch (err) {
    return json(req, { error: err.message }, 400);
  }
});
