/**
 * ShowMojo API key liveness check.
 *
 * The browser calls this (authenticated with Supabase JWT) to verify the
 * ShowMojo API key stored as a secret is valid. The key is never exposed
 * to the client — it stays in the server-side secret store.
 *
 * Required secrets:
 *   SHOWMOJO_API_KEY  — set via: supabase secrets set SHOWMOJO_API_KEY=<value>
 *   SUPABASE_URL / SUPABASE_ANON_KEY — injected automatically
 *
 * Returns: { connected: boolean, error?: string }
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return json({ connected: false, error: "Method not allowed" }, 405);
  }

  // Verify the caller is an authenticated Modus landlord (Supabase JWT + role check)
  const authHeader = req.headers.get("Authorization") ?? "";
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authHeader } } }
  );
  const { data: { user }, error: authErr } = await supabase.auth.getUser();
  if (authErr || !user) {
    return json({ connected: false, error: "Unauthorized" }, 401);
  }

  // Restrict to landlord role only
  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();
  if (profile?.role !== "landlord") {
    return json({ connected: false, error: "Forbidden" }, 403);
  }

  const apiKey = Deno.env.get("SHOWMOJO_API_KEY");
  if (!apiKey) {
    return json({ connected: false, error: "API key not configured" });
  }

  // Use the listings endpoint as a lightweight liveness probe.
  // ShowMojo API uses "Authorization: Token <key>" (not Bearer).
  try {
    const res = await fetch(
      "https://showmojo.com/api/v3/listings?limit=1",
      {
        headers: {
          Authorization: `Token ${apiKey}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(10_000),
      }
    );
    if (res.ok) {
      return json({ connected: true });
    }
    return json({ connected: false, error: `ShowMojo returned ${res.status}` });
  } catch (err) {
    return json({ connected: false, error: String(err) });
  }
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
