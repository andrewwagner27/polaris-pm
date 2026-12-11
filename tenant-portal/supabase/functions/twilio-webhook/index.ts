import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handle, validateTwilioSignature } from "./handler.ts";

const SUPABASE_URL       = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TWILIO_AUTH_TOKEN  = Deno.env.get("TWILIO_AUTH_TOKEN") ?? "";

serve(async (req) => {
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

  return handle(req, {
    authToken: TWILIO_AUTH_TOKEN,

    validateSignature: async ({ authToken, url, params, signature }) =>
      validateTwilioSignature({ authToken, url, params, signature }),

    async routeInbound({ from, body, messageSid }) {
      // Find tenant by phone_e164
      const { data: tenantRow } = await supabase.rpc("tenant_by_phone", { p_phone: from });
      const row = Array.isArray(tenantRow) ? tenantRow[0] : tenantRow;

      if (!row?.tenant_id || !row?.landlord_id) {
        return { persisted: false };
      }

      // Insert into messages (idempotent via UNIQUE index on sms_message_sid)
      const { error } = await supabase.from("messages").insert({
        sender_id:       row.tenant_id,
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
        console.error("twilio-webhook: insert message failed", error);
        return { persisted: false };
      }

      return { persisted: true };
    },

    async recordStatus({ messageSid, status, errorCode, errorMessage }) {
      // Append to delivery log
      await supabase.from("sms_delivery_log").insert({
        message_sid:   messageSid,
        status,
        error_code:    errorCode ?? null,
        error_message: errorMessage ?? null,
      });

      // Update the last-known status on the message row (non-critical; ignore error)
      await supabase
        .from("messages")
        .update({ sms_delivery_status: status })
        .eq("sms_message_sid", messageSid);
    },

    async isOptedOut(phone) {
      const { data } = await supabase.rpc("sms_is_opted_out", { p_phone: phone });
      return data === true;
    },

    async recordOptOut(phone) {
      await supabase.rpc("sms_record_opt_out", { p_phone: phone });
    },

    async recordOptIn(phone) {
      await supabase.rpc("sms_record_opt_in", { p_phone: phone });
    },
  });
});
