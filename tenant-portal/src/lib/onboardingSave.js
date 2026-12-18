// src/lib/onboardingSave.js
// Saves a setup step through the update-tenant-onboarding Edge Function. The same values are written each time, so
// trying again is safe. Temporary failures (no connection, server 5xx, rate limit) are retried, and a refused session
// is refreshed once. If it still fails, the error carries a sentence the tenant can act on.
const RETRY_DELAYS_MS = [600, 1500];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// supabase-js puts the Response on error.context for an HTTP error; a request that never got an answer has no status.
const statusOf = (error) => (typeof error?.context?.status === "number" ? error.context.status : 0);

async function serverMessage(error) {
  try {
    const body = await error.context.clone().json();
    return typeof body?.error === "string" ? body.error.trim() : "";
  } catch { return ""; }
}

function reason(status, message) {
  if (/valid US or Canadian phone number/i.test(message)) return "Enter a valid US or Canadian phone number.";
  if (status === 0) return "We couldn’t reach Modus. Check your internet connection and try again.";
  if (status === 401) return "Your sign-in has expired. Reopen your invitation link, or ask your manager for a new one.";
  if (status === 403 || status === 404) return "This invitation doesn’t match your account. Ask your manager to send a new one.";
  return `Something went wrong on our side. Wait a minute and try again. If it keeps happening, send your manager this code: ${status}.`;
}

export async function saveTenantDetails(client, body, { sleep = wait } = {}) {
  let refreshed = false;
  for (let attempt = 0; ; attempt++) {
    const { data, error } = await client.functions.invoke("update-tenant-onboarding", { body });
    if (!error && !data?.error) return;
    const status = error ? statusOf(error) : 500;
    const message = error ? await serverMessage(error) : String(data.error);
    const phoneRefused = /valid US or Canadian phone number/i.test(message);
    console.error("[onboarding] save failed:", status, message || error?.message);
    if (status === 401 && !refreshed) {
      refreshed = true;
      const { error: refreshError } = await client.auth.refreshSession();
      if (!refreshError) continue;
    }
    const temporary = !phoneRefused && (status === 0 || status === 429 || status >= 500);
    if (!temporary || attempt >= RETRY_DELAYS_MS.length) throw new Error(reason(status, message));
    await sleep(RETRY_DELAYS_MS[attempt]);
  }
}
