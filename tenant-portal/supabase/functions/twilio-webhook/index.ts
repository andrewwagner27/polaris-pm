import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handle } from "./handler.ts";

const SUPABASE_URL       = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TWILIO_AUTH_TOKEN  = Deno.env.get("TWILIO_AUTH_TOKEN") ?? "";

serve(async (req) => {
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

  const accountSid = Deno.env.get("TWILIO_ACCOUNT_SID");
  const senderNumber = Deno.env.get("TWILIO_FROM_NUMBER");
  if (!accountSid || !senderNumber || !TWILIO_AUTH_TOKEN) return new Response("Unavailable", {status:503});
  return handle(req, {
    authToken: TWILIO_AUTH_TOKEN,
    publicUrl: SUPABASE_URL + "/functions/v1/twilio-webhook",
    accountSid, senderNumber,
    allowReplies: false, // No chargeable TwiML replies during the pilot.

    async routeInbound({ from, body, messageSid }) {
      // Find tenant by phone_e164
      const { data: tenantRow, error: routeError } = await supabase.rpc("tenant_by_phone", { p_phone: from });
      if (routeError) throw routeError;
      const row = Array.isArray(tenantRow) ? tenantRow[0] : tenantRow;

      if (!row?.tenant_id || !row?.landlord_id) {
        return { persisted: false };
      }

      const { data: destination, error: lookupError } = await supabase.rpc("sms_destination", {p_tenant:row.tenant_id});
      if (lookupError) throw lookupError;
      if (!destination || destination !== from) return {persisted:false};
      const {data: resident, error: userError} = await supabase.from("tenants").select("user_id")
        .eq("id",row.tenant_id).eq("phone_e164",from).eq("sms_consent",true).maybeSingle();
      if (userError) throw userError;
      if (!resident?.user_id) return {persisted:false};
      const { error } = await supabase.from("messages").insert({
        sender_id:       resident.user_id,
        recipient_id:    row.landlord_id,
        tenant_id:       row.tenant_id,
        body,
        read:            false,
        source:          "sms",
        sms_message_sid: messageSid,
        sms_delivery_status: "delivered",
      });

      if (error && error.code === "23505") {
        // Duplicate MessageSid — idempotent, treat as success
        return { persisted: true };
      }
      if (error) {
        throw error;
      }

      return { persisted: true };
    },

    async recordStatus({ messageSid, status, errorCode, errorMessage }) {
      // Append to delivery log
      const {error: logError} = await supabase.from("sms_delivery_log").insert({
        message_sid:   messageSid,
        status,
        error_code:    errorCode ?? null,
        error_message: errorMessage ?? null,
      });

      if (logError) throw logError;
      const order = ["pending","queued","sending","sent","delivered","undelivered","failed"];
      if (!order.includes(status)) return;
      const {error} = await supabase
        .from("messages")
        .update({ sms_delivery_status: status })
        .eq("sms_message_sid", messageSid)
        .in("sms_delivery_status", order.slice(0,Math.min(order.indexOf(status),4)));
      if (error) throw error;
    },

    async isOptedOut(phone) {
      const { data, error } = await supabase.rpc("sms_is_opted_out", { p_phone: phone });
      if (error || typeof data !== "boolean") throw new Error("Opt-out lookup failed");
      return data === true;
    },

    async recordOptOut(phone) {
      const {error} = await supabase.rpc("sms_record_opt_out", { p_phone: phone });
      if (error) throw error;
    },

    async recordOptIn(phone) {
      const {error} = await supabase.rpc("sms_record_opt_in", { p_phone: phone });
      if (error) throw error;
    },
  }).catch(() => new Response("Messaging temporarily unavailable", {status:503}));
});
