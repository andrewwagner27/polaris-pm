#!/usr/bin/env node
// e2e/seed-qa.js — Provisions local Supabase with QA test users and seed data.
// Run once after `supabase start` and before `npx playwright test`.
//
// Creates:
//   - Landlord auth user (landlord@modus.test)
//   - Primary tenant auth user (jaida@modus.test, Lease B)
//   - Co-tenant auth user (alisia@modus.test, Lease B)
//   - 1 property, 1 unit
//   - Lease A (historical), Lease B (current: Jaida+Alisia), Lease C (future)
//   - A2 accounting entries for Lease B ($1,500 balance each)
//   - 1 pending ACH payment for Jaida ($1,500)
//
// Usage:
//   node e2e/seed-qa.js
//   # Or via npm script: npm run qa:seed

/* global process */
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL     = process.env.VITE_SUPABASE_URL     || "http://127.0.0.1:54321";
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ||
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const log  = (msg) => process.stdout.write(`  ${msg}\n`);
const fail = (msg, err) => { process.stderr.write(`  FAIL  ${msg}: ${err?.message || err}\n`); process.exit(1); };

// ── Create auth users ────────────────────────────────────────────────────────

async function ensureUser(email, password, metadata = {}) {
  // Check if exists
  const { data: { users } } = await admin.auth.admin.listUsers();
  const existing = users?.find(u => u.email === email);
  if (existing) { log(`  user exists  ${email}`); return existing.id; }

  const { data, error } = await admin.auth.admin.createUser({
    email, password, email_confirm: true, user_metadata: metadata,
  });
  if (error) fail(`createUser ${email}`, error);
  log(`  created user  ${email}  ${data.user.id}`);
  return data.user.id;
}

// ── Seed property + unit ─────────────────────────────────────────────────────

async function seedProperty() {
  const { data: existing } = await admin.from("properties").select("id").eq("name", "QA Test Property").maybeSingle();
  if (existing) { log(`property exists  ${existing.id}`); return existing.id; }

  const { data, error } = await admin.from("properties").insert({ name: "QA Test Property", address: "123 QA Lane", city: "Testville", state: "QA", zip: "00000" }).select("id").single();
  if (error) fail("insert property", error);
  log(`created property  ${data.id}`);
  return data.id;
}

async function seedUnit(propertyId) {
  const { data: existing } = await admin.from("units").select("id").eq("property_id", propertyId).eq("unit_number", "1A").maybeSingle();
  if (existing) { log(`unit exists  ${existing.id}`); return existing.id; }

  const { data, error } = await admin.from("units").insert({ property_id: propertyId, unit_number: "1A", rent_amount: 1500 }).select("id").single();
  if (error) fail("insert unit", error);
  log(`created unit  ${data.id}`);
  return data.id;
}

// ── Seed profiles ─────────────────────────────────────────────────────────────

async function ensureProfile(userId, role) {
  const { data: existing } = await admin.from("profiles").select("id").eq("id", userId).maybeSingle();
  if (existing) { log(`profile exists  ${userId}  (${role})`); return; }
  const { error } = await admin.from("profiles").insert({ id: userId, role });
  if (error) fail(`insert profile ${userId}`, error);
  log(`created profile  ${userId}  role=${role}`);
}

// ── Seed tenants ─────────────────────────────────────────────────────────────

async function seedTenant(name, email, userId, unitId) {
  const { data: existing } = await admin.from("tenants").select("id").eq("email", email).maybeSingle();
  if (existing) {
    // Always sync name so the Financials filter dropdown shows the expected label.
    await admin.from("tenants").update({ name }).eq("id", existing.id);
    log(`tenant exists  ${email}  ${existing.id}`);
    return existing.id;
  }

  const { data, error } = await admin.from("tenants").insert({
    name, email, user_id: userId, unit_id: unitId,
    lease_start: "2026-01-01", lease_end: "2026-12-31", archived: false,
  }).select("id").single();
  if (error) fail(`insert tenant ${name}`, error);
  log(`created tenant  ${name}  ${data.id}`);
  return data.id;
}

// ── Seed leases ──────────────────────────────────────────────────────────────

async function ensureLease(id, unitId, startDate, endDate, status) {
  const { data: existing } = await admin.from("leases").select("id").eq("id", id).maybeSingle();
  if (existing) { log(`lease exists  ${id}`); return id; }

  const { error } = await admin.from("leases").insert({ id, unit_id: unitId, start_date: startDate, end_date: endDate, status });
  if (error) fail(`insert lease ${id}`, error);
  log(`created lease  ${id}  (${status})`);
  return id;
}

async function ensureLeaseTenant(leaseId, tenantId) {
  const { data: existing } = await admin.from("lease_tenants").select("lease_id").eq("lease_id", leaseId).eq("tenant_id", tenantId).maybeSingle();
  if (existing) return;
  const { error } = await admin.from("lease_tenants").insert({ lease_id: leaseId, tenant_id: tenantId });
  if (error) fail(`insert lease_tenant ${leaseId}/${tenantId}`, error);
  log(`linked  tenant ${tenantId} → lease ${leaseId}`);
}

// ── Seed a pending payment ───────────────────────────────────────────────────

async function seedPendingPayment(tenantId, leaseId) {
  // Idempotent: check by the fixed stripe_payment_intent_id.
  const { data: existing } = await admin.from("payments").select("id")
    .eq("stripe_payment_intent_id", "pi_QA_TEST_PENDING_001").maybeSingle();
  if (existing) { log(`pending payment exists  ${existing.id}`); return existing.id; }

  const { data, error } = await admin.from("payments").insert({
    tenant_id: tenantId, lease_id: leaseId,
    amount_cents: 150000, status: "pending",
    stripe_payment_intent_id: "pi_QA_TEST_PENDING_001",
    created_at: new Date().toISOString(),
  }).select("id").single();
  if (error) fail("insert pending payment", error);
  log(`created pending payment  ${data.id}  $1,500`);
  return data.id;
}

// ── Seed manager workspace ───────────────────────────────────────────────────

async function seedManager(landlordId, propertyId) {
  const managerId = await ensureUser("manager@modus.test", "MōdusTest123!", { role: "manager" });

  const { data: existingProfile } = await admin.from("profiles").select("id, role").eq("id", managerId).maybeSingle();
  if (!existingProfile) {
    const { error } = await admin.from("profiles").insert({ id: managerId, role: "manager" });
    if (error) fail("insert manager profile", error);
    log(`created manager profile  ${managerId}`);
  } else if (existingProfile.role !== "manager") {
    await admin.from("profiles").update({ role: "manager" }).eq("id", managerId);
    log(`updated manager profile to role=manager  ${managerId}`);
  } else {
    log(`manager profile exists  ${managerId}`);
  }

  const { data: existingInvite } = await admin.from("manager_invitations")
    .select("id").eq("email", "manager@modus.test").eq("status", "accepted").maybeSingle();
  if (!existingInvite) {
    const { error } = await admin.from("manager_invitations").insert({
      invited_by: landlordId, email: "manager@modus.test",
      status: "accepted", accepted_by: managerId, accepted_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
    });
    if (error) fail("insert manager invitation", error);
    log(`created manager invitation (accepted)`);
  } else {
    log(`manager invitation exists`);
  }

  const { data: existingAssign } = await admin.from("manager_property_assignments")
    .select("id").eq("manager_user_id", managerId).eq("property_id", propertyId).maybeSingle();
  if (!existingAssign) {
    const { error } = await admin.from("manager_property_assignments").insert({
      manager_user_id: managerId, property_id: propertyId, assigned_by: landlordId,
    });
    if (error) fail("insert manager assignment", error);
    log(`created manager property assignment`);
  } else {
    log(`manager assignment exists`);
  }

  return managerId;
}

// ── Seed maintenance request ─────────────────────────────────────────────────

async function seedMaintenanceRequest(unitId, tenantId) {
  const { data: existing } = await admin.from("maintenance_requests")
    .select("id").eq("unit_id", unitId).eq("title", "QA Test: Leaky Faucet").maybeSingle();
  if (existing) { log(`maintenance request exists  ${existing.id}`); return existing.id; }

  const { data, error } = await admin.from("maintenance_requests").insert({
    unit_id: unitId, tenant_id: tenantId,
    title: "QA Test: Leaky Faucet", description: "Kitchen faucet drips constantly.",
    status: "open", priority: "normal",
  }).select("id").single();
  if (error) fail("insert maintenance request", error);
  log(`created maintenance request  ${data.id}`);
  return data.id;
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  log("QA seed starting…");

  const LEASE_A_ID = "00000001-0000-0000-0000-000000000001";
  const LEASE_B_ID = "00000001-0000-0000-0000-000000000002";
  const LEASE_C_ID = "00000001-0000-0000-0000-000000000003";

  const landlordId = await ensureUser("landlord@modus.test",  "MōdusTest123!", { role: "landlord" });
  const jaidaId    = await ensureUser("jaida@modus.test",    "MōdusTest123!", { role: "tenant" });
  const alisiaId   = await ensureUser("alisia@modus.test",   "MōdusTest123!", { role: "tenant" });

  // Profiles: landlord role for the landlord user
  await ensureProfile(landlordId, "landlord");

  const propertyId = await seedProperty();
  const unitId     = await seedUnit(propertyId);

  const jaidaTenantId  = await seedTenant("Jaida Williams",  "jaida@modus.test",  jaidaId,  unitId);
  const alisiaTenantId = await seedTenant("Alisia Williams", "alisia@modus.test", alisiaId, unitId);

  // Three sequential leases on the same unit
  await ensureLease(LEASE_A_ID, unitId, "2025-01-01", "2025-12-31", "expired");
  await ensureLease(LEASE_B_ID, unitId, "2026-01-01", "2026-12-31", "active");
  await ensureLease(LEASE_C_ID, unitId, "2027-01-01", "2027-12-31", "pending");

  // Lease B: Jaida + Alisia
  await ensureLeaseTenant(LEASE_B_ID, jaidaTenantId);
  await ensureLeaseTenant(LEASE_B_ID, alisiaTenantId);

  // Pending payment for Jaida on Lease B
  await seedPendingPayment(jaidaTenantId, LEASE_B_ID);

  // Manager workspace
  await seedManager(landlordId, propertyId);
  await seedMaintenanceRequest(unitId, jaidaTenantId);

  log("\n✓ QA seed complete.");
  log("  Landlord:  landlord@modus.test  / MōdusTest123!");
  log("  Jaida:     jaida@modus.test     / MōdusTest123!");
  log("  Alisia:    alisia@modus.test    / MōdusTest123!");
  log("  Manager:   manager@modus.test   / MōdusTest123!");
  log("\nNext: npx playwright test");
}

main().catch((e) => { console.error(e); process.exit(1); });
