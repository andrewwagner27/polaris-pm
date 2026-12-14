# ShowMojo ↔ Modus Integration

## API Overview

ShowMojo is a property showing-scheduling SaaS that handles vacancy listings, prospect inquiries,
self-scheduled showings, and application collection. The API documentation is at
https://docs.showmojo.com/docs/legacy/ (Legacy v3 — currently the only production-ready version).
The v4 API is marked "not yet available for integration" as of late 2026.

> **Note:** ShowMojo's sandbox is listed in their docs as "currently under development — real API
> requests may not function as expected." Test carefully before relying on API responses.

---

## Authentication

- **Method:** OAuth2 — obtain an access token via the endpoint documented at
  https://docs.showmojo.com/docs/legacy/obtain-access-token
- **Token usage:** `Authorization: Bearer <token>` header on API requests
- Older HTTPS webhook endpoints accepted a bearer token in the request; that behavior is deprecated
  in favor of HMAC-SHA256 signature verification (see Webhooks below)

---

## Webhook Events

ShowMojo fires a **single webhook feed** to a URL you configure in your ShowMojo dashboard under
the "Leads Webhook" / Export settings. It fires on **every lead or showing create/update/change**.

### Signature Verification (verified against live docs 2026-12-13)

Each POST includes:
- `X-ShowMojo-Timestamp` — Unix epoch seconds (when ShowMojo sent the request)
- `X-ShowMojo-Signature` — lowercase hex HMAC-SHA256

**Signing payload format:** `<timestamp>.<raw request body>` — the timestamp value, a literal `.`,
then the raw body bytes. Read the raw body before JSON-parsing it.

**Validation rules:**
1. Reject timestamps more than 5 minutes old (`Math.abs(now - ts) > 300`)
2. Recompute HMAC-SHA256 and compare with constant-time equality; reject mismatches

**Where to find the signing secret (Issue 9):**
Go to https://showmojo.com/settings/export → "Leads Webhook" section. ShowMojo generates a signing
secret there; copy it exactly. This is `SHOWMOJO_WEBHOOK_SECRET`. It is NOT an arbitrary string you
invent — it must be the value from that page.

### Delivery Guarantees (verified against live docs 2026-12-13)

- Endpoint must return exactly HTTP 200 within **15 seconds**; any other status = failure
- Failed events are **retried up to 5 times** at 5, 15, 45, 135, and 405 minutes (~10 hrs total)
- If 5 events exhaust retries within 24 hours, **the webhook is disabled** and account owner is
  emailed; it must be re-enabled manually
- Retries reuse the same `event.id` but rebuild the body and recompute signature headers each time
- **Out-of-order and duplicate delivery are possible** — deduplicate on `event.id`; use
  `last_event_at` to skip older events for a given lead

### Relevant `event.action` Values

| Stage in Modus Pipeline    | ShowMojo `event.action`                                      |
|----------------------------|--------------------------------------------------------------|
| Inquiry                    | `lead_created`, `inquired`                                   |
| Showing Scheduled          | `create` (showing created), `confirm`                        |
| Showing Completed          | `lockbox_showing_started`, `showing_feedback` (nearest)      |
| Screening                  | `screening_requested`, `screening_request_email_sent`        |
| Approved                   | `applicant_transitioned_to_resident`                         |
| Cancelled / No-Show        | `cancel`, `set_no_show`, `reschedule_request`                |
| Lead Updates               | `lead_updated`, `update`                                     |

> ShowMojo does not expose a discrete "showing completed" or "application received" event.
> `lockbox_showing_started` and `screening_requested` are the nearest proxies.

---

## REST API Endpoints (Legacy v3)

The API exposes these resource sections (exact paths not publicly listed; see
https://docs.showmojo.com/docs/legacy/):

| Resource       | Capabilities                                                |
|----------------|-------------------------------------------------------------|
| Listings       | List/create/update vacancy listings (up to 100 per request); deduplication by address, code, or MLS ID |
| Properties     | Property metadata                                           |
| Tours          | Fetch scheduled tour records                               |
| Report Export  | Export lead and showing reports                             |

**Connection test endpoint:** Use the listings endpoint with a small page size (e.g. `limit=1`) as a
lightweight liveness check for the API key. A 200 response means the key is valid and active.

---

## Subscription Tier Requirements

ShowMojo's pricing page was not publicly crawled, so specific plan names are not confirmed.
Based on API and webhook documentation:

- **Webhook access** requires a plan that includes "Leads Webhook / API Export" — typically an
  intermediate or higher tier (not confirmed as free-tier eligible)
- **API access** (REST endpoints) likely requires the same tier or above
- **Zapier integration** is available as an alternative for teams not on an API-tier plan

**Confirm with ShowMojo support before relying on API/webhook access.**

---

## What Is NOT Possible via API

| Capability                         | Status / Workaround                                      |
|------------------------------------|----------------------------------------------------------|
| "Showing completed" event          | No explicit event; infer from `lockbox_showing_started` or `showing_feedback` |
| "Application received" event       | No explicit event; use `screening_requested` as proxy   |
| Lease execution / signing          | Not handled by ShowMojo — hand off to DocuSign/lease tool |
| Move-in coordination               | Not in ShowMojo scope — handle in Modus                 |
| Screen / credit check results      | ShowMojo triggers screening but results come from the screening vendor |
| Prospect messaging (inbound)       | ShowMojo manages this; not surfaced via webhook payload  |
| Approval / denial decisions        | Must be set manually in ShowMojo or via Modus UI update  |

---

## Modus Integration Architecture

```
ShowMojo (prospect-facing)
  ↓  webhook POST (HMAC-SHA256 signed, JWT verification DISABLED)
Supabase Edge Function: showmojo-webhook
  ↓  upsert (service role, bypasses RLS)
leasing_pipeline table (Supabase)
  ↓  read (RLS: landlord_all + manager_read policies)
LandlordLeasing.jsx  →  /landlord/leasing
```

### Configuration Steps (Manual — Required by User)

1. **Get the signing secret**: Go to https://showmojo.com/settings/export → "Leads Webhook" section.
   Copy the signing secret ShowMojo shows there.
2. **Set secrets** in Supabase Edge Function secrets (Dashboard → Edge Functions → Secrets or CLI):
   ```
   supabase secrets set SHOWMOJO_WEBHOOK_SECRET=<value-from-showmojo-settings>
   supabase secrets set SHOWMOJO_API_KEY=<your-showmojo-api-key>
   ```
3. **Copy the webhook URL** from Modus Settings → ShowMojo tab (format:
   `https://<project-ref>.supabase.co/functions/v1/showmojo-webhook`)
4. **Register the webhook URL** in ShowMojo Dashboard → Export Settings → Leads Webhook
5. **Map listings to units**: For each ShowMojo listing, record its listing ID in the
   `units.showmojo_listing_id` column so the webhook can route prospects to the right unit.
   Until mapped, incoming prospects are flagged `needs_review = true` in the pipeline.
6. **Disable JWT verification** on the Edge Function (ShowMojo sends no Supabase JWT):
   Add to `supabase/config.toml`:
   ```toml
   [functions.showmojo-webhook]
   verify_jwt = false
   ```
   Or deploy with: `supabase functions deploy showmojo-webhook --no-verify-jwt`
7. **Verify** the connection status turns green after a successful API key test call.

### API Credentials Security

- **`SHOWMOJO_API_KEY`** is stored ONLY as a Supabase Edge Function secret. It is never stored in
  browser `localStorage`, client-readable Supabase columns, or anywhere the browser can access.
- The Settings UI stores a boolean flag (`showmojo_api_key_saved`) in the `landlords` table to
  indicate a key has been configured; the actual key value is in the secret store.
- The connection status indicator performs a live API test call through an Edge Function proxy,
  never directly from the browser.

---

## What Was Built in Modus

1. **`/landlord/leasing`** — Leasing pipeline board with 9 stages, prospect cards, unit/date display
2. **`supabase/migrations/20261213000000_leasing_pipeline.sql`** — `leasing_pipeline` table with
   RLS policies (landlord ownership + manager access), `needs_review` flag, `last_event_at` for
   idempotency, and `units.showmojo_listing_id` mapping column
3. **`supabase/functions/showmojo-webhook/index.ts`** — Signed webhook receiver + upsert with
   idempotency guard, out-of-order rejection, unit mapping, and exception queue
4. **`supabase/functions/showmojo-verify/index.ts`** — API key liveness test (proxied from UI)
5. **Settings → ShowMojo tab** — API key field (key stored server-side), webhook URL copy,
   verified connection status indicator

---

## Zapier Alternative

If ShowMojo's REST/webhook tier is not available, the ShowMojo → Zapier integration exposes the
same lead and showing events and can POST to Modus's webhook Edge Function URL as an HTTP step.
See https://docs.showmojo.com/docs/showmojo-api-public/zapier for the Zapier app.
