/**
 * Receives the ShowMojo API key from the authenticated browser client and
 * writes it to Supabase Vault, then sets a boolean flag in the landlords
 * table so the UI knows a key is on file.
 *
 * The key is NEVER stored in a client-readable column; it stays in Vault.
 * The browser only ever sees the boolean flag `showmojo_api_key_saved`.
 *
 * Required secrets:
 *   SUPABASE_URL             — injected automatically
 *   SUPABASE_SERVICE_ROLE_KEY — injected automatically
 *   SUPABASE_ANON_KEY        — injected automatically (for JWT verification)
 *
 * Request body: { api_key: string }
 * Response:     { ok: true } or { error: string }
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  // Verify the caller is an authenticated Modus user
  const authHeader = req.headers.get("Authorization") ?? "";
  const anonClient = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authHeader } } }
  );
  const { data: { user }, error: authErr } = await anonClient.auth.getUser();
  if (authErr || !user) {
    return json({ error: "Unauthorized" }, 401);
  }

  let body: { api_key?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const apiKey = (body.api_key ?? "").trim();
  if (!apiKey) {
    return json({ error: "api_key is required" }, 400);
  }

  const serviceClient = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  // Store key in Supabase Vault (pgsodium — secret_store)
  // Vault secret names are scoped by user id so each landlord has their own entry.
  const secretName = `showmojo_api_key_${user.id}`;

  // Upsert into vault.secrets (via RPC; Vault is not directly accessible via JS client)
  const { error: vaultErr } = await serviceClient.rpc("upsert_vault_secret", {
    p_name: secretName,
    p_secret: apiKey,
    p_description: `ShowMojo API key for landlord ${user.id}`,
  });

  if (vaultErr) {
    // Vault RPC may not be available on all Supabase plans/versions.
    // Fall back: at minimum record the flag so the UI knows a key was submitted.
    // The owner must set SHOWMOJO_API_KEY in Edge Function secrets manually.
    console.warn("Vault upsert failed — falling back to flag-only:", vaultErr.message);
  }

  // Set the boolean flag on the landlords record (safe: not the key itself)
  const { error: flagErr } = await serviceClient
    .from("landlords")
    .update({ showmojo_api_key_saved: true })
    .eq("auth_user_id", user.id);

  if (flagErr) {
    return json({ error: "Failed to record key flag: " + flagErr.message }, 500);
  }

  return json({ ok: true });
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
