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
    notificationsOnly: true,
    allowReplies: false, // No chargeable TwiML replies during the pilot.

    // Even if the handler fallback changes, never persist texts as portal messages.
    async routeInbound() { return {persisted:false}; },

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
