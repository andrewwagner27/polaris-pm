// supabase/functions/invite-tenant/index.ts
// Landlord-only. Sends a tenant their portal invitation from notifications@getmodusam.com (the verified domain).
// Names, property and unit are HTML-escaped, the subject has no line breaks, and the address is validated
// before any link is made. Deployed 2026-11-13 (v19, JWT verification on).
//
// Re-sending: an invitation link works once and expires. If the tenant was invited before but never finished
// signing up, Supabase refuses a second "invite" for the same address ("already been registered"), so a sign-in
// link (magic link) to the same address and onboarding page is sent instead. That includes someone who opened the link
// (which links their login) but never finished setting up. A tenant who finished gets 409: they should sign in or
// reset their password, not be re-invited.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, corsHeaders as buildCors, getCaller, isLandlord } from "../_shared/security.ts";

const FROM_EMAIL = "Modus Property Management <notifications@getmodusam.com>";
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"'`=]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;", "=": "&#61;" }[c] as string));
const oneLine = (v: unknown, max = 120) => String(v ?? "").replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const EMAIL_RE = /^[^\s@<>",]+@[^\s@<>",]+\.[^\s@<>",]+$/;

serve(async (req) => {
  const corsHeaders = buildCors(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const { action, tenant_id, tenant_name, tenant_email, unit_number, property_name, landlord_name } = await req.json();

    const supabaseAdmin = adminClient();

    // ── Authorization: landlord only ──
    const caller = await getCaller(req, supabaseAdmin);
    if (!isLandlord(caller)) {
      return new Response(JSON.stringify({ error: caller ? "Landlord access required" : "Authentication required" }), {
        status: caller ? 403 : 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Opening an invitation creates the login and links it, so a linked account may still be unfinished.
    const unfinished = (u: any) => u?.user_metadata?.invited === true && u.user_metadata.onboarding_complete !== true;

    // For the landlord's tenant screens: which linked tenants never finished setting up (ids only).
    if (action === "setup_status") {
      const { data: rows, error: rowsError } = await supabaseAdmin.from("tenants").select("id, user_id, units(properties(owner_email))").not("user_id", "is", null);
      if (rowsError) throw new Error(rowsError.message);
      const accounts = await Promise.all((rows || []).map(async (t: any) => {
        const { data } = await supabaseAdmin.auth.admin.getUserById(t.user_id);
        const incomplete = unfinished(data?.user);
        const ownsProperty = caller?.serviceRole || (
          !!caller?.user?.email && t.units?.properties?.owner_email?.toLowerCase() === caller.user.email.toLowerCase()
        );
        const setup = data?.user?.user_metadata?.tenant_setup;
        const stage = setup?.tenantId === t.id ? setup?.nextStage : null;
        const knownStages = ["Your info", "Set password", "Your unit", "Emergency contact", "Link bank", "Renters insurance", "All set"];
        const legacy = ["Your info", "Set password", "Your unit", "Emergency contact", null, null];
        const nextStage = !setup ? "Your info" : knownStages.includes(stage) ? stage : setup.tenantId === t.id ? legacy[setup.step] ?? null : null;
        let bankStage = null;
        let bank;   // the saved bank account, null when there is none, undefined when it couldn't be read
        if (ownsProperty) {
          const { data: attempt, error } = await supabaseAdmin.from("tenant_bank_setup_attempts")
            .select("stage").eq("tenant_id", t.id).eq("user_id", t.user_id)
            .order("created_at", { ascending: false }).limit(1).maybeSingle();
          if (!error) bankStage = attempt?.stage || null;
          // "inactive" is a linked account that isn't the default; "removed" was unlinked by the tenant.
          const { data: method, error: methodError } = await supabaseAdmin.from("tenant_payment_methods")
            .select("bank_name, last4").eq("tenant_id", t.id).neq("status", "removed")
            .order("status", { ascending: true }).order("created_at", { ascending: false }).limit(1).maybeSingle();
          if (!methodError) bank = method ? { name: method.bank_name, last4: method.last4 } : null;
        }
        return { id: t.id, incomplete, stage: ownsProperty && incomplete ? nextStage : null, bankStage, bank };
      }));
      const incomplete = accounts.filter((account) => account.incomplete);
      return new Response(JSON.stringify({
        unfinished: incomplete.map(({ id }) => id),
        stages: Object.fromEntries(incomplete.filter(({ stage }) => stage).map(({ id, stage }) => [id, stage])),
        bankStages: Object.fromEntries(accounts.filter(({ bankStage }) => bankStage).map(({ id, bankStage }) => [id, bankStage])),
        banks: Object.fromEntries(accounts.filter(({ bank }) => bank !== undefined).map(({ id, bank }) => [id, bank])),
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: tenantRow } = await supabaseAdmin.from("tenants").select("id, user_id").eq("id", tenant_id).maybeSingle();
    if (!tenantRow) throw new Error("Tenant not found");
    if (typeof tenant_email !== "string" || !EMAIL_RE.test(tenant_email.trim())) throw new Error("A valid tenant email is required");
    const { data: linked } = tenantRow.user_id ? await supabaseAdmin.auth.admin.getUserById(tenantRow.user_id) : { data: null };
    // An unfinished account may be sent a new link, but only to its own address: the link signs in to that account.
    const mayResend = unfinished(linked?.user) && (linked?.user?.email || "").toLowerCase() === tenant_email.trim().toLowerCase();
    if (tenantRow.user_id && !mayResend) {
      return new Response(JSON.stringify({
        error: "This tenant already has a portal account. Ask them to sign in, or to use “Forgot password” on the sign-in page.",
        code: "ALREADY_REGISTERED",
      }), { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const redirectTo = `https://www.getmodusam.com/onboarding?tenant_id=${encodeURIComponent(String(tenant_id))}`;
    // Generate the invitation link; for an address that was invited before but never finished, a sign-in link.
    let { data: inviteData, error: inviteError } = await supabaseAdmin.auth.admin.generateLink({
      type: "invite",
      email: tenant_email,
      options: { redirectTo, data: { full_name: tenant_name, tenant_id, invited: true } },
    });
    let resent = false;
    if (inviteError && /already been registered|already registered|email_exists/i.test(inviteError.message || "")) {
      ({ data: inviteData, error: inviteError } = await supabaseAdmin.auth.admin.generateLink({
        type: "magiclink", email: tenant_email, options: { redirectTo },
      }));
      resent = true;
    }

    if (inviteError) { console.error("generateLink error:", inviteError.message); throw new Error(inviteError.message); }
    const inviteLink = inviteData?.properties?.action_link;
    if (!inviteLink) { console.error("No invite link generated, inviteData:", JSON.stringify(inviteData)); throw new Error("Failed to generate invite link"); }

    // Send via Resend
    const resendKey = Deno.env.get("RESEND_API_KEY");
    if (!resendKey) { console.error("RESEND_API_KEY not set"); throw new Error("RESEND_API_KEY not set"); }

    const emailRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: FROM_EMAIL,
        to: tenant_email.trim(),
        subject: `You've been invited to your tenant portal — ${oneLine(property_name, 80)}`,
        html: `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#0A0B0D;font-family:'Helvetica Neue',sans-serif;">
          <table width="100%" cellpadding="0" cellspacing="0" style="background:#0A0B0D;padding:40px 20px;">
            <tr><td align="center">
              <table width="560" cellpadding="0" cellspacing="0" style="background:#111316;border:1px solid #252930;border-radius:12px;overflow:hidden;max-width:560px;width:100%;">
                <tr><td style="padding:32px 40px 24px;border-bottom:1px solid #252930;">
                  <p style="margin:0;font-size:11px;font-weight:600;color:#5C6270;letter-spacing:0.16em;text-transform:uppercase;">MODUS PROPERTY MANAGEMENT</p>
                </td></tr>
                <tr><td style="padding:36px 40px;">
                  <h1 style="margin:0 0 8px;font-size:28px;font-weight:400;color:#EDEAE2;font-family:Georgia,serif;">Welcome, ${esc(oneLine(tenant_name, 80))}</h1>
                  <p style="margin:0 0 24px;font-size:15px;color:#9095A0;line-height:1.6;">${esc(oneLine(landlord_name, 80) || "Your property manager")} has invited you to manage your tenancy at <strong style="color:#EDEAE2;">${esc(oneLine(property_name, 80))}</strong>, Unit ${esc(oneLine(unit_number, 20))} through Modus.</p>
                  <p style="margin:0 0 32px;font-size:14px;color:#9095A0;line-height:1.7;">Your tenant portal lets you pay rent, submit maintenance requests, message your property manager, and access your documents — all in one place.</p>
                  <table cellpadding="0" cellspacing="0" width="100%"><tr><td align="center">
                    <a href="${esc(inviteLink)}" style="display:inline-block;padding:14px 32px;background:#7A5C2E;color:#C9A96E;text-decoration:none;border-radius:8px;font-size:14px;font-weight:500;letter-spacing:0.03em;">Set up your account →</a>
                  </td></tr></table>
                  <p style="margin:28px 0 0;font-size:12px;color:#5C6270;text-align:center;">This link works once and expires after a short time. If it has expired, ask Modus management to send a new one. If you didn't expect this email, you can safely ignore it.</p>
                </td></tr>
                <tr><td style="padding:20px 40px;border-top:1px solid #252930;">
                  <p style="margin:0;font-size:11px;color:#5C6270;">Modus Property Management · Columbus, OH</p>
                </td></tr>
              </table>
            </td></tr>
          </table>
        </body></html>`,
      }),
    });

    if (!emailRes.ok) {
      const emailErr = await emailRes.json();
      console.error("Resend error:", JSON.stringify(emailErr)); throw new Error(`Resend error: ${emailErr.message}`);
    }

    // Mark tenant as invited
    await supabaseAdmin.from("tenants")
      .update({ invite_sent_at: new Date().toISOString(), invite_email: tenant_email })
      .eq("id", tenant_id);

    return new Response(JSON.stringify({ success: true, resent }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  } catch (err) {
    console.error("invite-tenant error:", err.message);
    return new Response(JSON.stringify({ error: err.message }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});