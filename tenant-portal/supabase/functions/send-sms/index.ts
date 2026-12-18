import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { corsHeaders } from "../_shared/security.ts";

// Retired. Older clients must refresh instead of sending directly to a tenant.
serve((req) => {
  const headers = corsHeaders(req);
  if (req.method === "OPTIONS") return new Response(null, {headers});
  return Response.json({error:"Refresh Modus to send messages in the portal."},{status:410,headers});
});
