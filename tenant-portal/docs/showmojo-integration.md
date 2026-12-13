# ShowMojo ↔ Modus Integration

## API Overview

ShowMojo is a property showing-scheduling SaaS that handles vacancy listings, prospect inquiries,
self-scheduled showings, and application collection. The API is documented at
https://docs.showmojo.com/docs/legacy/ (Legacy v3) and https://docs.showmojo.com/docs/showmojo-api-public/v4.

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

### Signature Verification

Each POST includes:
- `X-ShowMojo-Timestamp` — Unix epoch seconds
- `X-ShowMojo-Signature` — lowercase hex HMAC-SHA256 of `<timestamp>.<raw body>` keyed with your
  webhook signing secret

**Validation rules:**
1. Reject timestamps older than 5 minutes (replay protection)
2. Recompute HMAC and reject mismatches

### Delivery Guarantees

- Endpoint must return exactly HTTP 200 within **15 seconds**
- Any other response or timeout = failure
- Failed events are **retried 5 times** at 5, 15, 45, 135, and 405 minutes
- If 5 events exhaust retries within 24 hours, **the webhook is disabled** and the account owner is
  emailed
- Each event has a unique, increasing `event.id`; retries reuse the same id but rebuild the body
- **Out-of-order delivery is possible** — deduplicate by `event.id` and order by it

### Relevant `event.action` Values

| Stage in Modus Pipeline    | ShowMojo `event.action`                                      |
|----------------------------|--------------------------------------------------------------|
| Inquiry                    | `lead_created`, `inquired`                                   |
| Showing Scheduled          | `create` (showing created), `confirm`                        |
| Showing Completed          | `lockbox_showing_started`, `showing_feedback` (nearest)      |
| Application Received       | `screening_requested`, `screening_request_email_sent`        |
| Screening                  | `screening_requested`                                        |
| Approved                   | `applicant_transitioned_to_resident`                         |
| Cancelled / No-Show        | `cancel`, `set_no_show`, `reschedule_request`                |
| Lead Updates               | `lead_updated`, `update`                                     |
| Other Applicant Events     | `third_party_applicant_added`                                |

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
  ↓  webhook POST (HMAC-SHA256 signed)
Supabase Edge Function: showmojo-webhook
  ↓  upsert
leasing_pipeline table (Supabase)
  ↓  read
LandlordLeasing.jsx  →  /landlord/leasing
```

### Configuration Steps (Manual — Required by User)

1. **Generate a webhook signing secret** (any random string ≥ 32 chars)
2. **Set `SHOWMOJO_WEBHOOK_SECRET`** in Supabase Edge Function secrets (Dashboard → Edge Functions → Secrets)
3. **Copy the webhook URL** from Modus Settings → ShowMojo tab (format: `https://<project-ref>.supabase.co/functions/v1/showmojo-webhook`)
4. **Register the webhook URL** in ShowMojo Dashboard → Export Settings → Leads Webhook
5. **Obtain a ShowMojo API key** (if using REST endpoints for listing sync) and save it in Modus Settings → ShowMojo tab
6. **Verify** the connection status indicator turns green after the first event fires

---

## What Was Built in Modus

1. **`/landlord/leasing`** — Leasing pipeline board with 9 stages, prospect cards, unit/date display
2. **`supabase/migrations/STAGED_20261212000000_leasing_pipeline.sql`** — `leasing_pipeline` table
3. **`supabase/functions/showmojo-webhook/index.ts`** — Signed webhook receiver + upsert
4. **Settings → ShowMojo tab** — API key field, webhook URL copy, connection status indicator

---

## Zapier Alternative

If ShowMojo's REST/webhook tier is not available, the ShowMojo → Zapier integration exposes the
same lead and showing events and can POST to Modus's webhook Edge Function URL as an HTTP step.
See https://docs.showmojo.com/docs/showmojo-api-public/zapier for the Zapier app.
