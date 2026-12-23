import { ownerDispatch } from "./_lib/ownerDispatch.js";
// api/cron.js
// Consolidated cron handler: routes daily-recap, late-rent-reminder, autopay-collect.
// Replaces the three individual cron handler files.
//
// Routing (via vercel.json cron paths):
//   /api/cron?job=daily-recap        (runs at 12:00 UTC daily)
//   /api/cron?job=late-rent-reminder  (runs at 14:00 UTC on 5th, 4 days after rent is due)
//   /api/cron?job=autopay-collect     (runs at 14:00 UTC on 1st)
//
// ENV: CRON_SECRET, RESEND_API_KEY, STRIPE_SECRET_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY

/* global process */
import { rejectIfIsolated } from "./_lib/deployEnv.js";
import { hasCronSecret, getCaller, isLandlord, supabaseAdmin } from "./_lib/auth.js";
import { supabaseAdmin as supabase } from "./_lib/auth.js";
import { recapSince } from "./_lib/escalationNotify.js";
import { buildDailyRecap } from "./_lib/dailyRecap.js";
import { managementRecipients } from "./_lib/recipients.js";
import { sendEmailReliably, payloadKey, sendEmail } from "./_lib/email.js";
import { sendSms, smsBody } from "./_lib/sms.js";
import { runSafetySweeps } from "./_lib/safetySweep.js";
import { sendUnpaidRentAlert } from "./_lib/unpaidRentAlert.js";
import { createUpcomingRent } from "./_lib/upcomingRent.js";
import { assessLateFees } from "./_lib/lateFees.js";
import { reconcileOpenPayments } from "./_lib/paymentReconcile.js";
import { sendPropertyBillReminders } from "./_lib/propertyBillReminders.js";
import { escapeHtml } from "../src/lib/emailSafety.js";
import Stripe from "stripe";

// ── daily-recap ───────────────────────────────────────────────────────────

async function handleDailyRecap(req, res) {
  if (!hasCronSecret(req) && !isLandlord(await getCaller(req))) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const to = managementRecipients();
  if (!to.ok) {
    console.error("[daily-recap]", to.error);
    return res.status(500).json({ error: to.code, detail: to.error });
  }

  // Rent charges exist before tenants can pay early, and a missed run is caught up the next morning.
  if (hasCronSecret(req)) {
    // First, so a payment that did go through counts before late fees are worked out.
    await reconcileOpenPayments({ db: supabaseAdmin, send: sendEmailReliably, to: to.recipients, secretKey: process.env.STRIPE_SECRET_KEY });
    await createUpcomingRent({ db: supabaseAdmin, send: sendEmail, to: to.recipients });
    await assessLateFees({ db: supabaseAdmin, send: sendEmailReliably, to: to.recipients });
    await sendPropertyBillReminders({ db: supabaseAdmin, send: sendEmailReliably, to: to.recipients });
  }

  try {
    await runSafetySweeps({ db: supabaseAdmin, send: sendEmail, env: process.env });
  } catch (e) {
    console.error("[daily-recap] safety sweep failed:", e?.message || e);
  }

  const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

  async function sbFetch(path) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
        headers: { "apikey": SUPABASE_KEY, "Authorization": `Bearer ${SUPABASE_KEY}`, "Content-Type": "application/json" },
      });
      if (!r.ok) { console.error(`[daily-recap] read failed (${r.status}): ${path.split("?")[0]}`); return null; }
      const data = await r.json();
      return Array.isArray(data) ? data : null;
    } catch (e) {
      console.error(`[daily-recap] read failed: ${path.split("?")[0]}:`, e?.message || e);
      return null;
    }
  }

  const since = encodeURIComponent(recapSince());
  const olderSince = new Date(Date.now() - 14 * 24 * 3600e3).toISOString();
  const fiveDaysAgo  = encodeURIComponent(new Date(Date.now() - 5  * 24 * 3600e3).toISOString());
  const sevenDaysAgo = encodeURIComponent(new Date(Date.now() - 7  * 24 * 3600e3).toISOString());
  const oneDayAgo    = encodeURIComponent(new Date(Date.now() - 1  * 24 * 3600e3).toISOString());

  const [tickets, inspections, tenants, escalationRows, messages, olderEscalationRows, escalationEvents, ticketNotes,
    paymentsPendingStuck, paymentsFailed, paymentsSettled] = await Promise.all([
    sbFetch("maintenance_requests?select=id,title,priority,status,created_at,tenants(name,units(unit_number))&status=neq.resolved&order=created_at.desc"),
    sbFetch("inspections?select=id,status,inspection_date,created_at,tenants(name,units(unit_number))&status=neq.closed&order=created_at.desc"),
    sbFetch("tenants?select=id,name,lease_end,units(unit_number)&archived=eq.false&lease_end=not.is.null"),
    sbFetch(`ai_routing_logs?select=id,message_id,created_at,detected_intent,raw_message,action_taken,raw_openai_response,tenants(name,units(unit_number))&created_at=gte.${encodeURIComponent(recapSince())}&order=created_at.desc`),
    sbFetch(`messages?select=id,sender_id,body,created_at,tenants(name,user_id)&created_at=gte.${since}&order=created_at.desc`),
    sbFetch(`ai_routing_logs?select=id,message_id,created_at,detected_intent,raw_message,action_taken,raw_openai_response,tenants(name,units(unit_number))&created_at=gte.${encodeURIComponent(olderSince)}&created_at=lt.${since}&order=created_at.desc`),
    sbFetch(`agent_escalation_events?select=routing_log_id,event,created_at&event=in.(resolved,reopened)&created_at=gte.${encodeURIComponent(olderSince)}&order=created_at.asc`),
    sbFetch(`maintenance_comments?select=request_id,body,created_at,author_type,author_name,author_id,maintenance_requests(title)&author_type=eq.system&created_at=gte.${since}&order=created_at.asc`),
    sbFetch(`payments?select=id,amount_cents,created_at,tenants(name,units(unit_number))&status=eq.pending&created_at=lte.${fiveDaysAgo}&order=created_at.asc`),
    sbFetch(`payments?select=id,amount_cents,created_at,tenants(name,units(unit_number))&status=eq.failed&created_at=gte.${sevenDaysAgo}&order=created_at.desc`),
    sbFetch(`payments?select=id,amount_cents,created_at,paid_at,tenants(name,units(unit_number))&status=eq.paid&paid_at=gte.${oneDayAgo}&order=paid_at.desc`),
  ]);

  const recap = buildDailyRecap({ tickets, inspections, tenants, escalationRows, messages, olderEscalationRows, escalationEvents, ticketNotes, paymentsPendingStuck, paymentsFailed, paymentsSettled, since: decodeURIComponent(since), now: new Date() });
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const args = { to: to.recipients, subject: recap.subject, html: recap.html, text: recap.text };
  const key = hasCronSecret(req) ? payloadKey(`daily-recap:${day}`, args) : `daily-recap:manual:${Date.now()}`;
  const r = await sendEmailReliably({ ...args, idempotencyKey: key });

  if (!r.ok) {
    console.error(`[daily-recap] email ${r.result}:`, r.error);
    return res.status(r.status && r.status >= 400 ? r.status : 502).json({ error: r.error || "Email failed", result: r.result, attempts: r.attempts });
  }
  return res.status(200).json({ success: true, id: r.data?.id ?? null, incomplete: recap.incomplete, attempts: r.attempts });
}

// ── late-rent-reminder ────────────────────────────────────────────────────

async function handleLateRentReminder(req, res) {
  // Fail closed: with CRON_SECRET unset these jobs used to run for anyone (tenant reminders / ACH debits).
  if (!hasCronSecret(req)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const nyDate = new Date().toLocaleDateString("en-US", { timeZone: "America/New_York", day: "numeric" });
  if (nyDate !== "5" && req.query.force !== "true") {
    return res.status(200).json({ skipped: true, reason: `Not the 5th (today is the ${nyDate})` });
  }

  const month = new Date().toLocaleDateString("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit" });

  const { data: tenants, error: tenantsError } = await supabase
    .from("tenants")
    .select("id, name, email")
    .eq("status", "active")
    .not("email", "is", null);

  if (tenantsError) {
    console.error("[late-rent-reminder] tenants query failed:", tenantsError.message);
    return res.status(500).json({ error: "Failed to load tenants" });
  }

  const results = { sent: 0, skipped: 0, errors: 0, sms_sent: 0 };
  const lateTenants = [];

  for (const tenant of tenants || []) {
    try {
      const { data: due } = await supabase.rpc("a2_pay_rent_internal", { p_tenant: tenant.id });

      if (!due?.ledger_active || !due?.online_available || !(Number(due.payable_cents) > 0)) {
        results.skipped++;
        continue;
      }

      const dollars = (Number(due.payable_cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 });
      const firstName = (tenant.name || "Resident").split(" ")[0];

      await sendEmailReliably({
        to: tenant.email,
        subject: `Rent reminder — $${dollars} still due`,
        idempotencyKey: `late-rent-reminder/${month}/${tenant.id}`,
        html: `
          <div style="background:#0A0B0D;padding:32px 20px;font-family:'Helvetica Neue',sans-serif;">
            <div style="background:#111316;border:1px solid #252930;border-radius:12px;max-width:560px;margin:0 auto;overflow:hidden;">
              <div style="padding:24px 32px 20px;border-bottom:1px solid #252930;">
                <p style="margin:0;font-size:11px;font-weight:600;color:#5C6270;letter-spacing:0.16em;text-transform:uppercase;">MODUS PROPERTY MANAGEMENT</p>
                <h2 style="margin:8px 0 0;font-size:22px;font-weight:400;color:#EDEAE2;font-family:Georgia,serif;">Rent Reminder</h2>
              </div>
              <div style="padding:24px 32px;">
                <p style="color:#9095A0;font-size:14px;margin:0 0 20px;">Hi ${escapeHtml(firstName)}, this is a reminder that your rent payment hasn't been received yet this month.</p>
                <div style="background:#181C21;border-radius:8px;padding:16px;margin-bottom:20px;">
                  <div style="display:flex;justify-content:space-between;padding:8px 0;">
                    <span style="font-size:13px;color:#9095A0;">Balance due</span>
                    <span style="font-size:14px;font-weight:600;color:#E05252;">$${dollars}</span>
                  </div>
                </div>
                <p style="color:#9095A0;font-size:13px;margin:0 0 24px;">If rent isn't paid in full by the end of today, the 5th, a $50 late fee is added on the 6th. Please log in to pay online, or message your property manager if you have questions or have already paid.</p>
                <a href="https://getmodusam.com/pay" style="display:inline-block;padding:12px 24px;background:#7A5C2E;color:#C9A96E;border-radius:8px;text-decoration:none;font-weight:500;font-size:14px;">Pay rent →</a>
              </div>
              <div style="padding:16px 32px;border-top:1px solid #252930;">
                <p style="margin:0;font-size:11px;color:#5C6270;">Modus Property Management · Lakewood, OH</p>
              </div>
            </div>
          </div>
        `,
      });

      results.sent++;
      lateTenants.push({ name: tenant.name, dollars });
    } catch (err) {
      console.error(`[late-rent-reminder] error for tenant ${tenant.id}:`, err.message);
      results.errors++;
    }
  }

  if (lateTenants.length) {
    const names = lateTenants.map((t) => `${t.name || "Tenant"} ($${t.dollars})`).join(", ");
    const body = smsBody([
      "[Modus] Late rent reminder sent",
      lateTenants.length === 1 ? names : `${lateTenants.length} tenants: ${names}`,
    ]);
    const smsResult = await sendSms({ body, env: process.env });
    if (smsResult.ok) results.sms_sent = 1;
    else if (smsResult.reason !== "disabled" && smsResult.reason !== "disabled_preview") {
      console.error("[late-rent-reminder] SMS failed:", smsResult.reason, smsResult.error || "");
    }
  }

  // The owner and the property manager are told who is still unpaid.
  const alert = await sendUnpaidRentAlert({ db: supabase, send: sendEmail, env: process.env, month });
  results.unpaid_units = alert.units;

  console.log("[late-rent-reminder]", results);
  return res.status(200).json({ ok: true, ...results });
}

// ── autopay-collect ───────────────────────────────────────────────────────

const MAX_AMOUNT_CENTS = 10_000_000;

async function handleAutopayCollect(req, res) {
  // Fail closed: with CRON_SECRET unset these jobs used to run for anyone (tenant reminders / ACH debits).
  if (!hasCronSecret(req)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

  const { data: chargeRows, error: genError } = await supabase.rpc("a2_generate_charges");
  if (genError) {
    console.error("[autopay-collect] generate_charges failed:", genError.message);
  } else {
    const rows = Array.isArray(chargeRows) ? chargeRows : [];
    console.log("[autopay-collect] generate_charges:", {
      created: rows.filter(r => r.outcome === "created").length,
      skipped: rows.filter(r => String(r.outcome).startsWith("skipped")).length,
    });
  }

  const nyDay = new Date().toLocaleDateString("en-US", { timeZone: "America/New_York", day: "numeric" });
  if (nyDay !== "1" && req.query.force !== "true") {
    return res.status(200).json({ skipped: true, reason: `Not the 1st (today is the ${nyDay})` });
  }

  const month = new Date().toLocaleDateString("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit" });

  const { data: tenants, error: tenantsError } = await supabase
    .from("tenants")
    .select("id, name, email, tenant_payment_methods!inner(stripe_customer_id, stripe_payment_method_id, bank_name, last4)")
    .eq("status", "active")
    .eq("autopay_enabled", true)
    .eq("tenant_payment_methods.status", "active");

  if (tenantsError) {
    console.error("[autopay-collect] tenants query failed:", tenantsError.message);
    return res.status(500).json({ error: "Failed to load tenants" });
  }

  const results = { charged: 0, skipped: 0, errors: 0, details: [] };

  for (const tenant of tenants || []) {
    const pm = Array.isArray(tenant.tenant_payment_methods)
      ? tenant.tenant_payment_methods[0]
      : tenant.tenant_payment_methods;

    if (!pm?.stripe_customer_id || !pm?.stripe_payment_method_id) {
      results.skipped++;
      results.details.push({ tenant: tenant.name, result: "skipped", reason: "no payment method" });
      continue;
    }

    try {
      // A lease is one obligation. Autopay has no per-lease payment slot, so it never debits a shared lease
      // (two co-tenants with autopay would each be charged the full rent); a lookup failure also skips.
      const { data: leaseLinks, error: leaseErr } = await supabase.from("lease_tenants").select("lease_id").eq("tenant_id", tenant.id);
      if (leaseErr) {
        results.skipped++;
        results.details.push({ tenant: tenant.name, result: "skipped", reason: "lease lookup failed" });
        continue;
      }
      const leaseId = leaseLinks?.length === 1 ? leaseLinks[0].lease_id : null;
      if ((leaseLinks?.length || 0) > 1) {
        results.skipped++;
        results.details.push({ tenant: tenant.name, result: "skipped", reason: "multiple leases" });
        continue;
      }
      if (leaseId) {
        const { count: members, error: memErr } = await supabase.from("lease_tenants").select("tenant_id", { count: "exact", head: true }).eq("lease_id", leaseId);
        if (memErr || members == null || members > 1) {
          results.skipped++;
          results.details.push({ tenant: tenant.name, result: "skipped", reason: memErr ? "lease lookup failed" : "shared lease: autopay not supported" });
          continue;
        }
      }

      const { data: due, error: dueError } = await supabase.rpc("a2_pay_rent_internal", { p_tenant: tenant.id });

      if (dueError || !due?.ledger_active || !due?.online_available) {
        results.skipped++;
        results.details.push({ tenant: tenant.name, result: "skipped", reason: "online payment unavailable" });
        continue;
      }

      const payableCents = Number(due.payable_cents);
      if (!(payableCents > 0) || payableCents > MAX_AMOUNT_CENTS) {
        results.skipped++;
        results.details.push({ tenant: tenant.name, result: "skipped", reason: payableCents <= 0 ? "nothing due" : "amount exceeds cap" });
        continue;
      }

      const { data: tenantRow } = await supabase.from("tenants").select("unit_id").eq("id", tenant.id).maybeSingle();
      const { data: unit }      = tenantRow?.unit_id ? await supabase.from("units").select("property_id").eq("id", tenantRow.unit_id).maybeSingle() : { data: null };
      const { data: property }  = unit?.property_id  ? await supabase.from("properties").select("owner_email").eq("id", unit.property_id).maybeSingle() : { data: null };
      const { data: landlord }  = property?.owner_email ? await supabase.from("landlords").select("stripe_account_id, stripe_onboarded").eq("email", property.owner_email).eq("stripe_onboarded", true).maybeSingle() : { data: null };

      const ownerStripeAccountId = landlord?.stripe_onboarded ? landlord.stripe_account_id : null;
      if (!ownerStripeAccountId) {
        results.skipped++;
        results.details.push({ tenant: tenant.name, result: "skipped", reason: "owner stripe account not ready" });
        continue;
      }

      const platformFee = Math.round(payableCents * 0.05);
      const idempotencyKey = `autopay-${month}-${tenant.id}`;

      // The same slot Pay Rent uses, so autopay never debits a home whose earlier payment has no known outcome (F-02).
      const context = [tenant.id, pm.stripe_payment_method_id, payableCents, "autopay", month].join(":");
      const { data: slots, error: slotErr } = await supabase.rpc("acquire_payment_token", { p_tenant: tenant.id, p_context: context, ...(leaseId ? { p_lease_id: leaseId } : {}) });
      const slot = slots?.[0];
      if (slotErr || !slot || (!slot.is_new && slot.context !== context)) {
        results.skipped++;
        results.details.push({ tenant: tenant.name, result: "skipped", reason: slotErr || !slot ? "payment slot unavailable" : "an earlier payment is still being confirmed" });
        continue;
      }
      const closeSlot = (fields) => supabase.from("payment_idempotency_tokens").update(fields).eq("id", slot.token).eq("status", "pending");

      let paymentIntent;
      try {
        paymentIntent = await stripe.paymentIntents.create({
        amount: payableCents,
        currency: "usd",
        customer: pm.stripe_customer_id,
        payment_method: pm.stripe_payment_method_id,
        payment_method_types: ["us_bank_account"],
        confirm: true,
        application_fee_amount: platformFee,
        transfer_data: { destination: ownerStripeAccountId },
        metadata: {
          tenant_id: tenant.id,
          unit_id: tenantRow?.unit_id || "",
          purpose: "rent",
          source: "autopay",
          owner_stripe_account: ownerStripeAccountId,
          platform_fee_cents: String(platformFee),
        },
      }, { idempotencyKey });
      } catch (err) {
        // Only a definite refusal frees the slot. Anything else is settled by the morning check.
        if (err?.statusCode >= 400 && err.statusCode < 500 && err.statusCode !== 409) await closeSlot({ status: "failed" });
        throw err;
      }

      if (!["processing", "succeeded"].includes(paymentIntent.status)) {
        throw new Error(`Unexpected status: ${paymentIntent.status}`);
      }

      const { error: saveErr } = await supabase.from("payments").upsert([{
        tenant_id: tenant.id,
        lease_id: leaseId,
        unit_id: tenantRow?.unit_id || null,
        amount_cents: payableCents,
        platform_fee_cents: platformFee,
        owner_stripe_account: ownerStripeAccountId,
        status: "pending",
        stripe_payment_intent_id: paymentIntent.id,
        source: "ach",
        category: "Rent",
        origin: "autopay",
      }], { onConflict: "stripe_payment_intent_id", ignoreDuplicates: true });
      if (saveErr) throw new Error(`debited but not recorded (${paymentIntent.id}): ${saveErr.message}`);   // slot stays closed
      await closeSlot({ status: "committed", stripe_payment_intent_id: paymentIntent.id });

      results.charged++;
      results.details.push({ tenant: tenant.name, result: "charged", amount_cents: payableCents, pi: paymentIntent.id });

    } catch (err) {
      console.error(`[autopay-collect] error for ${tenant.name}:`, err.message);
      results.errors++;
      results.details.push({ tenant: tenant.name, result: "error", reason: err.message });
    }
  }

  console.log("[autopay-collect]", { month, ...results });
  return res.status(200).json({ ok: true, month, ...results });
}

// ── main router ───────────────────────────────────────────────────────────

export default async function handler(req, res) {
  if (rejectIfIsolated(res)) return;
  if (req.method !== "GET" && req.method !== "POST") return res.status(405).end();

  const job = req.query.job;
  if (job === "owner-alerts") return ownerDispatch(req,res,supabaseAdmin,process.env);
  if (job === "daily-recap")       return handleDailyRecap(req, res);
  if (job === "late-rent-reminder") return handleLateRentReminder(req, res);
  if (job === "autopay-collect")   return handleAutopayCollect(req, res);
  return res.status(400).json({ error: "Unknown job. Use ?job=daily-recap|late-rent-reminder|autopay-collect" });
}
