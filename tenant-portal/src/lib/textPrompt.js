import { normalizeTenantPhone } from "./tenantSetup.js";

// Ask once: only tenants who never answered. Any saved answer (setup, settings, "No thanks", or a STOP text) records a method.
export function shouldAskAboutTexts(row) {
  return !!row?.id && row.sms_consent !== true && !row.sms_consent_method && !!normalizeTenantPhone(row.phone || "");
}
