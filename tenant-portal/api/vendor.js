// api/vendor.js
// Consolidated vendor handler: routes vendor-ticket and vendor-verify-pin actions.
// Replaces api/vendor-ticket.js and api/vendor-verify-pin.js.
//
// Routing (via vercel.json rewrite):
//   POST /api/vendor-ticket      → ?_route=ticket
//   POST /api/vendor-verify-pin  → ?_route=verify-pin
//
// ENV: VENDOR_SESSION_SECRET (required — fails closed with 500 if missing).

/* global process */
import { rejectIfIsolated } from "./_lib/deployEnv.js";
import crypto from "node:crypto";
import { supabaseAdmin as supabase, timingSafeEqualStr } from "./_lib/auth.js";
import {
  verifyVendorSession, hashVendorToken, createVendorSession, isVendorSessionConfigured,
} from "./_lib/vendorSession.js";
import { sendEmail } from "./_lib/email.js";
import { vendorQuoteSubmitted, vendorWorkCompleted } from "./_lib/maintenanceNotify.js";
import { sweepCompletionFollowups } from "./_lib/maintenanceFollowup.js";
import { TICKET_PRIVATE, withPrivate } from "../src/lib/maintenanceColumns.js";

// ── vendor-ticket helpers ─────────────────────────────────────────────────

export const notifyDeps = { send: sendEmail };
async function notifyManagement(fn, args) {
  try { return (await fn({ db: supabase, send: notifyDeps.send, env: process.env, ...args })).status; }
  catch (e) { console.error("vendor-ticket notification error:", e?.message || e); return "failed"; }
}

const BUCKET = "maintenance-photos";
const SIGNED_URL_TTL = 600;

const TICKET_FIELDS = [
  "id", "title", "description", "category", "priority", "status", "created_at",
  "scheduled_date", "scheduled_time", "vendor_name", "property_address",
  "work_order_accepted_at", "quote_amount", "quote_notes", "quote_submitted_at",
  "quote_approved_at", "invoice_notes",
];
const COMMENT_FIELDS = ["id", "body", "author_type", "author_name", "created_at"];

export const VENDOR_VISIBLE_AUTHOR_TYPES = Object.freeze(["vendor", "pm_to_vendor"]);
export function isVendorVisibleComment(c) {
  return c?.visible_to_tenant === true || VENDOR_VISIBLE_AUTHOR_TYPES.includes(c?.author_type);
}

const UPLOAD_KINDS = { photo: "vendor", quote: "quote", invoice: "invoice" };
const UPLOAD_EXTS = new Set(["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "pdf"]);

const MAX_COMMENT = 2000;
const MAX_NOTES = 2000;
const MAX_NAME = 120;
const MAX_QUOTE = 1_000_000;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
}

export function vendorView(ticket) {
  const view = pick(ticket, TICKET_FIELDS);
  if (ticket.work_order_accepted_at && ticket.entry_instructions) {
    view.entry_instructions = ticket.entry_instructions;
  }
  return view;
}

const isClosed    = (t) => t.status === "resolved" || t.status === "pending_review";
const canQuote    = (t) => !isClosed(t) && t.status !== "quote_submitted" && !t.quote_approved_at;
const canComplete = (t) => !!t.quote_approved_at && !isClosed(t);

function requireAccepted(t) {
  if (!t.work_order_accepted_at) throw new HttpError(403, "Work order must be accepted first", "not_accepted");
}

function cleanText(value, max, field, { required = false } = {}) {
  if (value === undefined || value === null || value === "") {
    if (required) throw new HttpError(400, `${field} is required`);
    return null;
  }
  if (typeof value !== "string") throw new HttpError(400, `${field} must be a string`);
  const v = value.trim();
  if (required && !v) throw new HttpError(400, `${field} is required`);
  if (v.length > max) throw new HttpError(400, `${field} is too long`);
  return v || null;
}

function sessionFromRequest(req) {
  const h = req.headers || {};
  return h["x-vendor-session"] || h["X-Vendor-Session"] || null;
}

async function loadSessionTicket(req) {
  const result = verifyVendorSession(sessionFromRequest(req));
  if (!result.ok) throw new HttpError(401, "Vendor session invalid or expired", result.reason);

  const { data } = await supabase
    .from("maintenance_requests")
    .select(`*, ${TICKET_PRIVATE}`)
    .eq("id", result.claims.tid)
    .maybeSingle();
  const ticket = withPrivate(data);

  if (!ticket || !ticket.vendor_token) throw new HttpError(401, "Vendor session invalid or expired", "revoked");
  if (!timingSafeEqualStr(hashVendorToken(ticket.vendor_token), result.claims.th)) {
    throw new HttpError(401, "Vendor session invalid or expired", "revoked");
  }
  if (!ticket.vendor_token_expires_at || new Date(ticket.vendor_token_expires_at) < new Date()) {
    throw new HttpError(401, "Vendor link expired", "link_expired");
  }
  return ticket;
}

async function addVendorComment(ticket, body) {
  const { error } = await supabase.from("maintenance_comments").insert({
    request_id:        ticket.id,
    body,
    author_type:       "vendor",
    author_name:       ticket.vendor_name || "Vendor",
    visible_to_tenant: false,
  });
  if (error) throw new HttpError(500, "Failed to save comment");
}

async function updateTicket(ticket, fields) {
  const { error } = await supabase.from("maintenance_requests").update(fields).eq("id", ticket.id);
  if (error) throw new HttpError(500, "Failed to update ticket");
}

async function actionPreview(body) {
  const token = body.token;
  if (typeof token !== "string" || !token || token.length > 200) throw new HttpError(400, "token required");
  const { data: t } = await supabase
    .from("maintenance_requests")
    .select("title, vendor_token_expires_at")
    .eq("vendor_token", token)
    .maybeSingle();
  if (!t) { await sleep(500); throw new HttpError(404, "Invalid link", "invalid_link"); }
  if (!t.vendor_token_expires_at || new Date(t.vendor_token_expires_at) < new Date()) {
    throw new HttpError(410, "Link expired", "link_expired");
  }
  return { valid: true, title: t.title || "" };
}

async function actionGet(ticket) {
  const { data: comments } = await supabase
    .from("maintenance_comments")
    .select("*")
    .eq("request_id", ticket.id)
    .order("created_at", { ascending: true });

  let photos = [];
  const { data: files } = await supabase.storage.from(BUCKET).list(ticket.id);
  const paths = (files || [])
    .filter(f => f?.name && !f.name.startsWith("."))
    .map(f => `${ticket.id}/${f.name}`);
  if (paths.length) {
    const { data: signed } = await supabase.storage.from(BUCKET).createSignedUrls(paths, SIGNED_URL_TTL);
    photos = (signed || [])
      .filter(s => s?.signedUrl)
      .map(s => ({ name: String(s.path || "").split("/").pop(), url: s.signedUrl }));
  }

  return {
    ticket: vendorView(ticket),
    comments: (comments || []).filter(isVendorVisibleComment).map(c => pick(c, COMMENT_FIELDS)),
    photos,
  };
}

async function actionAcceptWorkOrder(ticket, body) {
  if (ticket.work_order_accepted_at) return { ok: true, already_accepted: true };
  const name  = cleanText(body.signature_name, MAX_NAME, "signature_name", { required: true });
  const email = cleanText(body.vendor_email, 254, "vendor_email");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "vendor_email is invalid");

  const today = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  await updateTicket(ticket, {
    work_order_accepted_at: new Date().toISOString(),
    work_order_accepted_by: name,
    vendor_email:           email,
  });
  await addVendorComment(ticket, `Work order accepted and signed by ${name} on ${today}.`);
  return { ok: true };
}

async function actionComment(ticket, body) {
  requireAccepted(ticket);
  if (isClosed(ticket)) throw new HttpError(409, "Ticket is closed for comments", "closed");
  const text = cleanText(body.body, MAX_COMMENT, "body", { required: true });
  await addVendorComment(ticket, text);
  return { ok: true };
}

async function actionSubmitQuote(ticket, body) {
  requireAccepted(ticket);
  if (!canQuote(ticket)) throw new HttpError(409, "A quote cannot be submitted for this ticket now", "bad_state");
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_QUOTE) throw new HttpError(400, "amount is invalid");
  const rounded = Math.round(amount * 100) / 100;
  const notes = cleanText(body.notes, MAX_NOTES, "notes");

  await updateTicket(ticket, {
    quote_amount:       rounded,
    quote_notes:        notes ?? "",
    quote_submitted_at: new Date().toISOString(),
    status:             "quote_submitted",
  });
  await addVendorComment(ticket, `Quote submitted: $${rounded}${notes ? `. Notes: ${notes}` : ""}`);
  const notification = await notifyManagement(vendorQuoteSubmitted, { ticket });
  return { ok: true, notification };
}

async function actionComplete(ticket, body) {
  requireAccepted(ticket);
  if (!canComplete(ticket)) throw new HttpError(409, "Work cannot be marked complete for this ticket now", "bad_state");
  const notes = cleanText(body.invoice_notes, MAX_NOTES, "invoice_notes");

  let invoicePath = null;
  if (body.invoice_path !== undefined && body.invoice_path !== null && body.invoice_path !== "") {
    const prefix = `${ticket.id}/`;
    const p = body.invoice_path;
    if (typeof p !== "string" || !p.startsWith(prefix) ||
        !/^invoice-\d+-[a-z0-9]+\.[a-z0-9]+$/.test(p.slice(prefix.length))) {
      throw new HttpError(400, "invoice_path is invalid");
    }
    invoicePath = body.invoice_path;
  }

  await updateTicket(ticket, {
    status:        "pending_review",
    invoice_url:   invoicePath,
    invoice_notes: notes,
  });
  const name = ticket.vendor_name || "Vendor";
  await addVendorComment(ticket, `${name} marked work as complete and submitted for review.${notes ? ` Notes: ${notes}` : ""}`);
  const notification = await notifyManagement(vendorWorkCompleted, { ticket, actionAt: new Date().toISOString() });
  try { await sweepCompletionFollowups({ db: supabase, send: notifyDeps.send, env: process.env, ticketId: ticket.id }); }
  catch (e) { console.error("[vendor] completion check failed:", e?.message || e); }
  return { ok: true, invoice_path: invoicePath, notification };
}

async function actionUploadUrl(ticket, body) {
  requireAccepted(ticket);
  const prefix = UPLOAD_KINDS[body.kind];
  if (!prefix) throw new HttpError(400, "kind must be photo, quote or invoice");
  const ext = String(body.ext || "").toLowerCase().replace(/^\./, "");
  if (!UPLOAD_EXTS.has(ext)) throw new HttpError(400, "File type not allowed");

  if (body.kind === "photo"   && isClosed(ticket))     throw new HttpError(409, "Ticket is closed", "closed");
  if (body.kind === "quote"   && !canQuote(ticket))    throw new HttpError(409, "Quote not allowed now", "bad_state");
  if (body.kind === "invoice" && !canComplete(ticket)) throw new HttpError(409, "Invoice not allowed now", "bad_state");

  const rand = crypto.randomBytes(5).toString("hex");
  const path = `${ticket.id}/${prefix}-${Date.now()}-${rand}.${ext}`;
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data?.signedUrl) throw new HttpError(500, "Could not create upload URL");
  return { path, signed_url: data.signedUrl };
}

const SESSION_ACTIONS = {
  get:               (t)    => actionGet(t),
  accept_work_order: (t, b) => actionAcceptWorkOrder(t, b),
  comment:           (t, b) => actionComment(t, b),
  submit_quote:      (t, b) => actionSubmitQuote(t, b),
  complete:          (t, b) => actionComplete(t, b),
  upload_url:        (t, b) => actionUploadUrl(t, b),
};

// ── vendor-ticket sub-handler ─────────────────────────────────────────────

async function handleTicket(req, res) {
  if (!isVendorSessionConfigured()) {
    console.error("VENDOR_SESSION_SECRET not configured — vendor portal disabled");
    return res.status(500).json({ error: "Vendor access is not configured" });
  }

  const body = (req.body && typeof req.body === "object") ? req.body : {};
  const action = body.action;

  try {
    if (action === "preview") return res.status(200).json(await actionPreview(body));

    const run = Object.prototype.hasOwnProperty.call(SESSION_ACTIONS, action) ? SESSION_ACTIONS[action] : null;
    if (!run) return res.status(400).json({ error: "Unknown action" });

    const ticket = await loadSessionTicket(req);
    return res.status(200).json(await run(ticket, body));
  } catch (err) {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    }
    console.error("vendor-ticket error:", err?.message);
    return res.status(500).json({ error: "Internal error" });
  }
}

// ── vendor-verify-pin sub-handler ─────────────────────────────────────────

const FAILURE_DELAY_MS = 750;
// Wrong PINs allowed per contractor link; a new link from the landlord starts again.
export const MAX_PIN_FAILURES = 10;
const LOCKED_MESSAGE = "Too many incorrect PINs. Ask the property manager to send you a new link.";

async function handleVerifyPin(req, res) {
  if (!isVendorSessionConfigured()) {
    console.error("VENDOR_SESSION_SECRET not configured — vendor login disabled");
    return res.status(500).json({ error: "Vendor access is not configured" });
  }

  const { token, pin } = req.body || {};
  if (typeof token !== "string" || !token || typeof pin !== "string" || !/^\d{4}$/.test(pin)) {
    return res.status(400).json({ error: "token and 4-digit pin required" });
  }

  const { data: ticket } = await supabase
    .from("maintenance_requests")
    .select("id, vendor_token, vendor_pin, vendor_token_expires_at, work_order_accepted_at, vendor_pin_failures")
    .eq("vendor_token", token)
    .maybeSingle();

  if (!ticket) {
    await sleep(FAILURE_DELAY_MS);
    return res.status(404).json({ error: "Invalid link" });
  }

  if (!ticket.vendor_token_expires_at || new Date(ticket.vendor_token_expires_at) < new Date()) {
    return res.status(410).json({ error: "Link expired" });
  }

  // Claim one of the link's tries before comparing, so guesses sent at the same time are counted too.
  const used = Number(ticket.vendor_pin_failures) || 0;
  if (used >= MAX_PIN_FAILURES) return res.status(429).json({ error: LOCKED_MESSAGE, code: "locked" });
  const { data: claimed, error: claimError } = await supabase
    .from("maintenance_requests")
    .update({ vendor_pin_failures: used + 1 })
    .eq("id", ticket.id).eq("vendor_token", token).eq("vendor_pin_failures", used)
    .select("id");
  if (claimError || !claimed?.length) {
    await sleep(FAILURE_DELAY_MS);
    return res.status(429).json({ error: "Please wait a moment and try again.", code: "busy" });
  }

  if (!timingSafeEqualStr(String(ticket.vendor_pin || ""), pin)) {
    await sleep(FAILURE_DELAY_MS);
    const left = MAX_PIN_FAILURES - used - 1;
    if (left <= 0) return res.status(429).json({ error: LOCKED_MESSAGE, code: "locked" });
    return res.status(401).json({ error: `Incorrect PIN. ${left} ${left === 1 ? "try" : "tries"} left.`, tries_left: left });
  }
  await supabase.from("maintenance_requests").update({ vendor_pin_failures: 0 }).eq("id", ticket.id).eq("vendor_token", token);

  const { session, expiresAt } = createVendorSession({
    ticketId: ticket.id,
    vendorToken: ticket.vendor_token,
    tokenExpiresAt: ticket.vendor_token_expires_at,
  });

  return res.status(200).json({
    ok: true,
    ticket_id: ticket.id,
    work_order_accepted_at: ticket.work_order_accepted_at,
    session,
    session_expires_at: expiresAt,
  });
}

// ── main router ───────────────────────────────────────────────────────────

export default async function handler(req, res) {
  if (rejectIfIsolated(res)) return;
  if (req.method !== "POST") return res.status(405).end();

  const route = req.query?._route;
  if (route === "verify-pin") return handleVerifyPin(req, res);
  if (route === "ticket" || !route) return handleTicket(req, res);
  return res.status(404).json({ error: "Unknown vendor route" });
}

// Named exports for tests that import the original file paths
export { handleTicket as vendorTicketHandler, handleVerifyPin as vendorVerifyPinHandler };
