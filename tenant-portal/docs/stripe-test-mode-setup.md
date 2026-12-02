# Stripe test-mode configuration

This guide walks through configuring the three Stripe credential variables for local
development and Vercel preview deployments. **Never paste secret keys into chat or
commit them to git.**

---

## Variables required

| Variable | Where used | Format |
|---|---|---|
| `STRIPE_SECRET_KEY` | Vercel API functions + Supabase Edge Functions | `sk_test_...` |
| `VITE_STRIPE_PUBLISHABLE_KEY` | Vite frontend build | `pk_test_...` |
| `STRIPE_WEBHOOK_SECRET` | `api/stripe-webhook.js` (platform events) | `whsec_...` |

The Edge Functions use their own `.env` file and get `STRIPE_SECRET_KEY` from there
(see `supabase/functions/.env`). The Vercel API layer reads it from Vercel env vars.

---

## Step 1 — Get your test keys from Stripe Dashboard

1. Go to **dashboard.stripe.com → Developers → API keys**
2. Make sure the **Test mode** toggle is on (orange banner at top)
3. Copy **Publishable key** (`pk_test_...`) — safe to use in frontend builds
4. Click **Reveal test key** next to the **Secret key** (`sk_test_...`) — treat this as a secret

---

## Step 2 — Local development

### Vite frontend (`.env.local`)

Add to `tenant-portal/.env.local` (never commit — in `.gitignore`):

```
VITE_STRIPE_PUBLISHABLE_KEY=pk_test_<your key>
VITE_DEPLOYMENT_ENV=development
```

The `stripeConfig.js` guard will block live keys in non-production builds.

### Supabase Edge Functions (`supabase/functions/.env`)

Copy the example and fill in:

```powershell
Copy-Item supabase/functions/.env.example supabase/functions/.env
```

Then edit `supabase/functions/.env`:

```
STRIPE_SECRET_KEY=sk_test_<your key>
STRIPE_WEBHOOK_SECRET=whsec_<see Step 3>
STRIPE_CONNECT_WEBHOOK_SECRET=whsec_<see Step 3>
```

### Vercel API layer (local via Vercel CLI)

If running `vercel dev` locally:

```powershell
vercel env add STRIPE_SECRET_KEY development
# paste sk_test_... when prompted
```

---

## Step 3 — Webhook signing secrets

The webhook secret changes every time `stripe listen` starts. It is printed at the
top of the `stripe listen` output — **do not hardcode it**.

### Local webhook forwarding

Open **two terminals**:

**Terminal 1 — platform events (tenant-initiated payments):**

```powershell
stripe listen --forward-to http://localhost:54321/functions/v1/stripe-webhook
```

Copy the `whsec_...` printed at startup into `supabase/functions/.env` as
`STRIPE_WEBHOOK_SECRET`.

**Terminal 2 — connected-account events (payout events, account updates):**

```powershell
stripe listen --forward-to http://localhost:54321/functions/v1/stripe-webhook --connect
```

Copy its `whsec_...` as `STRIPE_CONNECT_WEBHOOK_SECRET`.

These are **two separate signing secrets** — the webhook handler validates them
independently depending on the event source.

---

## Step 4 — Vercel preview / staging

Set secrets in Vercel without exposing them in chat or the CLI output. Use the
Vercel dashboard:

1. Go to **vercel.com → your project → Settings → Environment Variables**
2. Add each variable scoped to **Preview** (or **Production** for prod):
   - `STRIPE_SECRET_KEY` = `sk_test_...`
   - `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` and `VITE_STRIPE_PUBLISHABLE_KEY` = `pk_test_...`
   - `STRIPE_WEBHOOK_SECRET` = your Stripe Dashboard webhook endpoint's signing secret
3. For Supabase Edge Functions in staging, set via the Supabase dashboard under
   **Project → Settings → Edge Functions → Secrets**

---

## Step 5 — Production

Production uses `sk_live_...` / `pk_live_...` keys, set through the same Vercel
env vars scoped to **Production** only. The `stripeConfig.js` guard blocks live
keys unless `VITE_DEPLOYMENT_ENV=production` is set in the Vercel production build.

The production webhook signing secret comes from **Stripe Dashboard → Developers →
Webhooks → platform endpoint → Signing secret**. It does not change unless you
regenerate it.

---

## Checklist before E2E test run

- [ ] `STRIPE_SECRET_KEY=sk_test_...` in `supabase/functions/.env`
- [ ] `VITE_STRIPE_PUBLISHABLE_KEY=pk_test_...` in `.env.local`
- [ ] `stripe listen` running, `STRIPE_WEBHOOK_SECRET` updated with the new `whsec_...`
- [ ] `stripe listen --connect` running, `STRIPE_CONNECT_WEBHOOK_SECRET` updated
- [ ] Local Supabase running (`npx supabase start`)
- [ ] Vercel dev server running (`vercel dev`)
- [ ] Test: open the tenant Pay Rent screen, select a saved bank, pay — confirm
      webhook fires, `payments` row is created with `stripe_payment_intent_id` set,
      `platform_fee_cents` = 5% of gross, `status` transitions to `succeeded`
