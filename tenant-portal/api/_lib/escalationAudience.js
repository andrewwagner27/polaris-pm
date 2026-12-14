// api/_lib/escalationAudience.js
// Who is emailed when the tenant AI hands a message to a person.
//
//   everyday (a question the AI couldn't answer, a complaint, "I want a person")
//              → the manager(s) assigned to that tenant's property
//   drastic  (emergencies, injuries and incidents, legal threats)
//              → the manager(s) AND the owner list (recipients.js, purpose "escalation")
//
// Safety rule: an escalation always reaches somebody. No assigned manager, no usable address, or a failed lookup
// → the owner list, exactly as before managers existed. Manager addresses come from the sign-in account of people
// whose role is still "manager" and who are still assigned, so revoking access also stops the emails. Never throws.

import { parseEmailList } from "../../src/lib/emailSafety.js";
import { managementRecipients } from "./recipients.js";

// Legal trouble in the tenant's own words. A plain lease question ("when does my lease end?") is not drastic.
const LEGAL = /\b(?:lawyers?|attorneys?|lawsuits?|legal (?:action|aid|notice)|su(?:e|ing) (?:you|modus|the|my|management|over|for)|take (?:you|this|modus) to court|small claims|court (?:date|order|case)|evict(?:ed|ion|ing)?|fair housing|discriminat\w+|retaliat\w+|health department|code (?:violation|enforcement)|uninhabitable|rent escrow|subpoena)\b/i;

export function isDrastic(classification, message = "") {
  const c = classification || {};
  return c.tier === "TIER1_EMERGENCY" || c.urgency === "EMERGENCY" || c.life_safety === true || c.owner_topic === "incident" || LEGAL.test(String(message || ""));
}

// Addresses of the managers assigned to a property, or [] when there are none or anything fails.
export async function propertyManagerEmails(db, propertyId) {
  if (!propertyId) return [];
  try {
    const { data: rows, error } = await db.from("manager_property_assignments").select("manager_user_id").eq("property_id", propertyId);
    if (error) throw new Error(error.message || "assignment lookup failed");
    const ids = [...new Set((rows || []).map((r) => r.manager_user_id).filter(Boolean))];
    if (!ids.length) return [];
    const { data: profiles, error: roleErr } = await db.from("profiles").select("id, role").in("id", ids);
    if (roleErr) throw new Error(roleErr.message || "role lookup failed");
    const emails = [];
    for (const p of (profiles || []).filter((x) => x.role === "manager" && ids.includes(x.id))) {
      const { data, error: userErr } = await db.auth.admin.getUserById(p.id);
      if (userErr) console.error("[escalation-audience] manager account lookup failed:", userErr.message || userErr);
      else if (data?.user?.email) emails.push(data.user.email);
    }
    return parseEmailList(emails.join(",")).valid;
  } catch (e) {
    console.error("[escalation-audience] manager lookup failed, using the owner:", e?.message || e);
    return [];
  }
}

// → { ok: true, recipients, source, toOwner } or { ok: false, code, error } (nobody is configured at all).
// source: "PROPERTY_MANAGER", "PROPERTY_MANAGER+<owner source>", or the owner source alone.
export async function escalationAudience({ db, propertyId, classification, message, env }) {
  const managers = await propertyManagerEmails(db, propertyId);
  if (managers.length && !isDrastic(classification, message)) return { ok: true, recipients: managers, source: "PROPERTY_MANAGER", toOwner: false };
  const owner = managementRecipients(env, { purpose: "escalation" });
  if (!managers.length) return owner.ok ? { ...owner, toOwner: true } : owner;
  if (!owner.ok) {
    console.error("[escalation-audience] drastic escalation without an owner address:", owner.error);
    return { ok: true, recipients: managers, source: "PROPERTY_MANAGER", toOwner: false };
  }
  return { ok: true, recipients: [...new Set([...owner.recipients, ...managers])], source: `PROPERTY_MANAGER+${owner.source}`, toOwner: true };
}
