// src/lib/maintenanceColumns.js
// The maintenance_requests columns signed-in clients (tenants AND landlords) may read. Migration
// 20261117000000_vendor_credentials_private grants SELECT on exactly these to "authenticated": vendor_token, vendor_pin,
// vendor_phone, vendor_email and work_order_accepted_ip are server-only, so select("*") is refused. The landlord app
// gets a ticket's vendor link + PIN from the landlord-only RPC landlord_vendor_access(). Keep in sync with the grant
// (tests/vendor-credentials.test.mjs checks both).
export const TICKET_COLUMNS = "id, tenant_id, unit_id, category, title, description, status, priority, photos, resolved_at, created_at, notes, vendor_name, scheduled_date, property_name, updated_at, vendor_token_expires_at, availability, scheduled_time, entry_instructions, quote_submitted_at, quote_approved_at, quote_approved_by, work_order_accepted_at, work_order_accepted_by, owner_approval_required, owner_approved_at, billable_to_tenant, is_emergency, ai_generated, ai_intent_summary";

// Repair money and contractor paperwork: readable by the owner, and by the manager of that building. Never ask for these on
// a tenant page (STAGED_20261225000000_management_only_data keeps them in maintenance_private).
const PRIVATE = ["cost", "nte_amount", "quote_amount", "quote_notes", "invoice_url", "invoice_notes", "invoice_amount", "receipts"];
export const TICKET_PRIVATE = `maintenance_private(${PRIVATE.join(", ")})`;
export const STAFF_TICKET_COLUMNS = `${TICKET_COLUMNS}, ${TICKET_PRIVATE}`;

// Puts the management part back on the ticket, so the owner's pages, the contractor page and the e-mails read ticket.cost as before.
export function withPrivate(ticket) {
  if (!ticket) return ticket;
  const { maintenance_private: p, ...rest } = ticket, extra = Array.isArray(p) ? p[0] : p;
  return { ...rest, ...Object.fromEntries(PRIVATE.map((k) => [k, extra?.[k] ?? ticket[k] ?? null])) };
}
export const withPrivateRows = (r) => (r?.data ? { ...r, data: Array.isArray(r.data) ? r.data.map(withPrivate) : withPrivate(r.data) } : r);
