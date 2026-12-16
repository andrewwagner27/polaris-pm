import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handle } from "./handler.ts";
import { corsHeaders } from "../_shared/security.ts";

const SUPABASE_URL        = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TWILIO_ACCOUNT_SID  = Deno.env.get("TWILIO_ACCOUNT_SID") ?? "";
const TWILIO_AUTH_TOKEN   = Deno.env.get("TWILIO_AUTH_TOKEN") ?? "";
const TWILIO_FROM_NUMBER  = Deno.env.get("TWILIO_FROM_NUMBER") ?? "";
const TWILIO_ENABLED = Deno.env.get("TWILIO_ENABLED") === "true" &&
  Deno.env.get("TENANT_SMS_ENABLED") === "true" &&
  Boolean(TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN && TWILIO_FROM_NUMBER);
const pilotPhone = Deno.env.get("TENANT_SMS_PILOT_PHONE");

serve(async (req) => {
  const headers = corsHeaders(req);
  if (req.method === "OPTIONS") return new Response(null, { headers });
  try {
    const response = await dispatch(req);
    for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
    return response;
  } catch {
    return Response.json({error:"SMS service unavailable"}, {status:503, headers});
  }
});

async function dispatch(req: Request) {
  // Authenticate caller using JWT
  const authHeader = req.headers.get("Authorization") ?? "";
  const userSupabase = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY") ?? "", {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: authErr } = await userSupabase.auth.getUser();

  if (authErr || !user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401, headers: { "Content-Type": "application/json" },
    });
  }

  // Verify caller is landlord or manager
  const svc = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
  const { data: profile } = await svc.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !["landlord", "manager"].includes(profile.role)) {
    return new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403, headers: { "Content-Type": "application/json" },
    });
  }

  // For managers: verify they are assigned to the target tenant's property.
  // Parse tenant_id from the body before passing to handle() so we can gate here.
  if (profile.role === "manager") {
    let bodyClone: { tenant_id?: string };
    try {
      bodyClone = await req.clone().json();
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON" }), {
        status: 400, headers: { "Content-Type": "application/json" },
      });
    }
    if (bodyClone?.tenant_id) {
      const { data: assigned } = await svc.rpc("is_manager_for_tenant", {
        p_manager_id: user.id,
        p_tenant_id:  bodyClone.tenant_id,
      });
      if (!assigned) {
        return new Response(JSON.stringify({ error: "Forbidden: tenant not in assigned property" }), {
          status: 403, headers: { "Content-Type": "application/json" },
        });
      }
    }
  }

  return handle(req, {
    enabled:    TWILIO_ENABLED,
    callerId:   user.id,

    async resolveTenant(tenantId) {
      const { data } = await svc
        .from("tenants")
        .select(`
          id,
          user_id,
          phone_e164,
          sms_consent,
          unit_id,
          units!inner(property_id, properties!inner(owner_email))
        `)
        .eq("id", tenantId)
        .single();

      if (!data?.user_id) return null;
      const {data: destination, error: denied} = await svc.rpc("sms_destination", {p_tenant: tenantId});
      if (denied || !destination || destination !== data.phone_e164) return null;
      if (TWILIO_ENABLED && destination !== pilotPhone) return null;
      // Management messages are household-visible. Keep shared leases in-app.
      const {data: links, error: linkError} = await svc.from("lease_tenants").select("lease_id").eq("tenant_id", tenantId);
      if (linkError || !links || links.length > 1) return null;
      if (links.length) {
        const { count, error } = await svc.from("lease_tenants").select("tenant_id", {count:"exact", head:true}).eq("lease_id",links[0].lease_id);
        if (error || count !== 1) return null;
      }

      // Resolve landlord user ID from owner email via targeted RPC
      // (replaces the previous auth.admin.listUsers() O(n) scan)
      const ownerEmail = (data as any).units?.properties?.owner_email;
      if (!ownerEmail) return null;

      const { data: ownerId } = await svc
        .rpc("resolve_owner_id_by_email", { p_email: ownerEmail });
      if (!ownerId || (profile.role === "landlord" && ownerId !== user.id)) return null;

      return {
        tenant_id:   data.id,
        user_id:     data.user_id,
        phone_e164:  data.phone_e164 ?? null,
        sms_consent: (data as any).sms_consent === true,
        landlord_id: (ownerId as string | null) ?? null,
      };
    },

    async isOptedOut(phone) {
      const { data, error } = await svc.rpc("sms_is_opted_out", { p_phone: phone });
      return Boolean(error) || data !== false;
    },

    async persistMessage({ senderId, recipientId, tenantId, body, messageSid, deliveryStatus, source, idempotencyKey }) {
      const { data, error } = await svc.from("messages").insert({
        sender_id:           senderId,
        recipient_id:        recipientId,
        tenant_id:           tenantId,
        body,
        read:                false,
        source: deliveryStatus === "pending" ? source : "in_app",
        sms_request_key: idempotencyKey,
        sms_message_sid: messageSid,
        sms_delivery_status: deliveryStatus,
      }).select("id").single();

      if (error?.code === "23505") {
        // Duplicate — find existing
        const { data: existing } = await svc
          .from("messages")
          .select("id")
          .eq("sender_id", senderId).eq("tenant_id", tenantId).eq("sms_request_key", idempotencyKey)
          .single();
        return { duplicate: true as const, existing_id: existing?.id ?? "" };
      }
      if (error) throw error;
      return { message_id: data!.id };
    },

    async updateMessageStatus({messageId, messageSid, deliveryStatus}) {
      const {error} = await svc.from("messages").update({
        sms_message_sid: messageSid, sms_delivery_status: deliveryStatus,
      }).eq("id",messageId).eq("sender_id",user.id).select("id").single();
      if (error) throw error;
    },

    async sendViaTwilio({ to, body }) {
      const url = `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json`;
      const creds = btoa(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`);

      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Authorization": `Basic ${creds}`,
          "Content-Type":  "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ To: to, From: TWILIO_FROM_NUMBER, Body: body,
          StatusCallback: SUPABASE_URL + "/functions/v1/twilio-webhook" }).toString(),
      });

      if (!res.ok) {
        throw new Error(`Twilio API error ${res.status}`);
      }

      const data = await res.json();
      if (!data.sid) throw new Error("Missing message SID");
      return { sid: data.sid };
    },
  });
}
