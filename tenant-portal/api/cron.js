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
import { morningChecks } from "./_lib/morningChecks.js";
import { sendRentReminders, missedReminderEmail, heldReminderEmail } from "./_lib/rentReminder.js";
import { recordRun, jobProblems } from "./_lib/jobRuns.js";
import { compareWithStripe, saveComparison } from "./_lib/stripeCompare.js";
import { finishOpenBankSetups } from "../supabase/functions/_shared/bank-setup.js";
import { stripeGetter } from "../supabase/functions/_shared/stripe-events.js";
import { sendPropertyBillReminders } from "./_lib/propertyBillReminders.js";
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
  const problems = [];
  if (hasCronSecret(req)) {
    // First, so a payment that did go through counts before late fees are worked out.
    await reconcileOpenPayments({ db: supabaseAdmin, send: sendEmailReliably, to: to.recipients, secretKey: process.env.STRIPE_SECRET_KEY });
    // A bank verified on Stripe's page is saved without the tenant having to come back (F-32).
    if (process.env.STRIPE_SECRET_KEY) {
      try {
        const banks = await finishOpenBankSetups({ db: supabaseAdmin, stripeGet: stripeGetter(process.env.STRIPE_SECRET_KEY) });
        if (banks.checked) console.log("[bank-setup]", banks);
      } catch (e) { console.error("[bank-setup] failed:", e?.message || e); }
    }
    await createUpcomingRent({ db: supabaseAdmin, send: sendEmail, to: to.recipients });
    await assessLateFees({ db: supabaseAdmin, send: sendEmailReliably, to: to.recipients });
    await sendPropertyBillReminders({ db: supabaseAdmin, send: sendEmailReliably, to: to.recipients });
    problems.push(...await jobProblems(supabaseAdmin, "daily-recap"));
    const compared = await compareWithStripe({ db: supabaseAdmin, secretKey: process.env.STRIPE_SECRET_KEY });
    await saveComparison(supabaseAdmin, compared);
    problems.push(...compared.lines);
    problems.push(...await morningChecks({ db: supabaseAdmin }));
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

  const recap = buildDailyRecap({ tickets, inspections, tenants, escalationRows, messages, olderEscalationRows, escalationEvents, ticketNotes, paymentsPendingStuck, paymentsFailed, paymentsSettled, problems, since: decodeURIComponent(since), now: new Date() });
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const args = { to: to.recipients, subject: recap.subject, html: recap.html, text: recap.text };
  const key = hasCronSecret(req) ? payloadKey(`daily-recap:${day}`, args) : `daily-recap:manual:${Date.now()}`;
  const r = await sendEmailReliably({ ...args, idempotencyKey: key });

  if (!r.ok) {
    console.error(`[daily-recap] email ${r.result}:`, r.error);
    return res.status(r.status && r.status >= 400 ? r.status : 502).json({ error: r.error || "Email failed", result: r.result, attempts: r.attempts });
  }
  return res.status(200).json({ success: true, id: r.data?.id ?? null, incomplete: recap.incomplete, problems: problems.length, attempts: r.attempts });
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

  let r;
  try {
    r = await sendRentReminders({ db: supabase, send: sendEmailReliably });
  } catch (e) {
    console.error("[late-rent-reminder] failed:", e?.message || e);
    const to = managementRecipients();
    const text = "Modus could not read the tenant list, so no rent reminders were sent today. Please remind unpaid tenants yourself: the $50 late fee is added tomorrow, the 6th.";
    if (to.ok) await sendEmailReliably({ to: to.recipients, subject: "Action needed: no rent reminders were sent", text, html: `<p>${text}</p>`, idempotencyKey: `reminder-failed/${month}` });
    return res.status(500).json({ error: "Failed to load tenants" });
  }
  // errors counts everyone who was not reached for certain; the job is then recorded as failed.
  const results = { sent: r.sent.length, already_sent: r.alreadySent, skipped: r.skipped, confirming: r.confirming, errors: r.missed.length, sms_sent: 0 };

  if (r.sent.length || r.missed.length) {
    const names = r.sent.map((t) => `${t.name} ($${(t.cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })})`).join(", ");
    const body = smsBody([
      r.sent.length ? "[Modus] Late rent reminder sent" : "[Modus] Late rent reminder",
      ...(r.sent.length ? [r.sent.length === 1 ? names : `${r.sent.length} tenants: ${names}`] : []),
      ...(r.missed.length ? [`NOT delivered to ${r.missed.length}: ${r.missed.map((m) => `Unit ${m.unit}`).join(", ")}`] : []),
    ]);
    const smsResult = await sendSms({ body, env: process.env });
    if (smsResult.ok) results.sms_sent = 1;
    else if (smsResult.reason !== "disabled" && smsResult.reason !== "disabled_preview") {
      console.error("[late-rent-reminder] SMS failed:", smsResult.reason, smsResult.error || "");
    }
  }
  for (const m of [r.missed.length && missedReminderEmail(r.missed, r.month), r.held.length && heldReminderEmail(r.held, r.month)].filter(Boolean)) {
    const to = managementRecipients(), { key, ...mail } = m;
    const told = to.ok ? await sendEmailReliably({ to: to.recipients, ...mail, idempotencyKey: payloadKey(key, { to: to.recipients, ...mail }) }) : { ok: false, error: to.error };
    if (!told.ok) console.error("[late-rent-reminder] owner not told about reminders that were not sent:", told.error || told.result);
  }

  // The owner and the property manager are told who is still unpaid.
  const alert = await sendUnpaidRentAlert({ db: supabase, send: sendEmail, env: process.env, month });
  results.unpaid_units = alert.units;
  // The run is only good when the owner's list is complete and was delivered.
  const alertOk = !alert.error && !alert.unchecked && (alert.results || []).every((x) => ["sent", "duplicate"].includes(x.status));
  if (!alertOk) results.owner_alert = alert.unchecked ? `${alert.unchecked} not checked` : "not delivered";

  console.log("[late-rent-reminder]", results);
  return res.status(200).json({ ok: !results.errors && alertOk, ...results });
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
    console.error("[autopay-collect] generate_charges failed:", genError.message);   // the morning job creates them again and e-mails if it can't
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
  const run = { "daily-recap": handleDailyRecap, "late-rent-reminder": handleLateRentReminder, "autopay-collect": handleAutopayCollect }[job];
  // Scheduled runs are recorded (F-21). Anyone else, such as the owner's "send recap now", goes straight through.
  if (run) return hasCronSecret(req) ? recordRun(supabaseAdmin, job, run, req, res) : run(req, res);
  return res.status(400).json({ error: "Unknown job. Use ?job=daily-recap|late-rent-reminder|autopay-collect" });
}
