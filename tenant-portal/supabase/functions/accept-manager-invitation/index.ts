/**
 * accept-manager-invitation Edge Function
 *
 * Called when a manager clicks their invitation link.
 * Validates the token, sets profiles.role = 'manager', marks invitation accepted.
 *
 * POST /functions/v1/accept-manager-invitation
 * Body: { token: string }
 * Auth: Bearer <user JWT> (the manager must be signed in)
 *
 * Returns: { success: true } | { error: string }
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const { token } = await req.json();
    if (!token || typeof token !== "string") {
      return new Response(JSON.stringify({ error: "token required" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // Service-role client for privileged writes
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // User client to identify the caller
    const userClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } },
    );
    const { data: { user }, error: authErr } = await userClient.auth.getUser();
    if (authErr || !user) {
      return new Response(JSON.stringify({ error: "not authenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // Look up the invitation
    const { data: inv, error: invErr } = await admin
      .from("manager_invitations")
      .select("id, email, status, expires_at, accepted_by")
      .eq("token", token)
      .maybeSingle();

    if (invErr || !inv) {
      return new Response(JSON.stringify({ error: "invitation not found" }), { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    if (inv.status !== "pending") {
      // Idempotent retry: if this caller already accepted, return success instead of 409.
      if (inv.status === "accepted" && inv.accepted_by === user.id) {
        return new Response(JSON.stringify({ success: true, already_accepted: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: `invitation is ${inv.status}` }), { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    if (new Date(inv.expires_at) < new Date()) {
      await admin.from("manager_invitations").update({ status: "expired" }).eq("id", inv.id);
      return new Response(JSON.stringify({ error: "invitation expired" }), { status: 410, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // Email must match (case-insensitive)
    if (user.email?.toLowerCase() !== inv.email.toLowerCase()) {
      return new Response(JSON.stringify({ error: "this invitation is for a different email address" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // Role-safety guard: never downgrade a landlord or tenant to manager.
    const { data: existing } = await admin
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle();
    const existingRole = existing?.role;
    if (existingRole && existingRole !== "manager") {
      return new Response(
        JSON.stringify({ error: `cannot accept: account already has role '${existingRole}'` }),
        { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // Upsert the user's profile to role='manager'
    const { error: profileErr } = await admin
      .from("profiles")
      .upsert({ id: user.id, role: "manager" }, { onConflict: "id" });
    if (profileErr) throw profileErr;

    // Mark invitation accepted
    await admin.from("manager_invitations").update({
      status: "accepted",
      accepted_at: new Date().toISOString(),
      accepted_by: user.id,
    }).eq("id", inv.id);

    // Audit log
    await admin.from("manager_audit_log").insert({
      actor_id: user.id,
      action: "invitation_accepted",
      details: { invitation_id: inv.id, email: inv.email },
    });

    return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (err) {
    console.error("accept-manager-invitation error:", err);
    return new Response(JSON.stringify({ error: "internal error" }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
