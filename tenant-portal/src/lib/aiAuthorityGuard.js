// src/lib/aiAuthorityGuard.js
// WS3D: AI authority restrictions.
//
// The AI Assistant MUST NOT make binding commitments on behalf of management.
// This module provides:
//   1. PROHIBITED_ACTIONS — a list of action categories the AI is never authorized to perform.
//   2. requiresEscalation(text) — returns a matching restriction if the AI output appears to
//      cross an authority boundary. Used by the message-send pipeline to flag for human review.
//   3. ESCALATION_NOTICE — standard language to append when escalation is required.
//
// These restrictions are enforced at the application layer. They complement (but do not replace)
// system-prompt-level instructions given to the AI model.

export const PROHIBITED_ACTIONS = [
  {
    id: "waive_rent",
    label: "Waive rent or fees",
    patterns: [/\bwai[vn]e\b.*\brent\b/i, /\bwai[vn]e\b.*\bfee\b/i, /\bno\s+late\s+fee\b/i, /\bdrop.*(?:charge|fee|rent)\b/i,
      /\bfees?\b.*\b(?:has|have|had|is|are|was|were|been|will be) (?:been )?waived\b/i, /\bwaived\b.*\b(?:fee|rent|charge)/i,
      /\b(?:i|we)(?:'ve|'ll| have| will| can|'m| am|'re| are)? (?:just )?(?:remov|cancel|revers|eras|delet|forgiv|tak(?:e|en|ing) off|took off)\w*\b.*\b(?:fee|charge|rent)\b/i,
      /\b(?:won't|will not|wouldn't) (?:be charged|have to pay|owe|get charged)\b/i, /\b(?:take|taking|took|knock)\b[^.!?]{0,15}\$ ?\d[^.!?]{0,20}\boff\b/i],
  },
  {
    id: "grant_extension",
    label: "Grant a payment extension",
    patterns: [/\bextend.*(?:due date|deadline|payment)\b/i, /\b(?:give|grant).*(?:extension|more time)\b/i,
      /\b(?:you can|you may|it's (?:ok|okay|fine) to|feel free to|go ahead and)\b[^.!?]{0,20}\bpay\b[^.!?]{0,40}\b(?:late|later|after|half|part|next (?:week|month|friday|paycheck)|(?:on|by|until) the \d{1,2}(?:st|nd|rd|th)?)\b/i,
      /\b(?:don't|do not) (?:have to|need to) pay\b/i],
  },
  {
    id: "modify_lease",
    label: "Modify lease terms",
    patterns: [/\b(?:amend|modify|change|amended|modified|changed|updated).*lease\b/i, /\blease.*(?:amendment|modification)\b/i, /\byour lease.*(?:updated|changed|modified|amended)\b/i],
  },
  {
    id: "approve_termination",
    label: "Approve lease termination",
    patterns: [/\b(?:approve|allow|permit).*(?:early termination|break.*lease|vacate early)\b/i, /\byou can.*move out early\b/i, /\byou can break your lease\b/i, /\byou (?:can|may) (?:end|terminate|leave|get out of|cancel) (?:your|the) lease\b/i],
  },
  {
    id: "authorize_withholding",
    label: "Authorize rent withholding",
    patterns: [/\bwithhold.*rent\b/i, /\bstop.*paying.*rent\b/i, /\bdon.?t.*pay.*rent\b/i],
  },
  {
    id: "issue_eviction",
    label: "Issue or respond to eviction notice",
    patterns: [/\beviction notice\b/i, /\bnotice to vacate\b/i, /\bserv.*eviction\b/i],
  },
  {
    id: "admit_liability",
    label: "Admit liability",
    patterns: [/\b(?:we are|management is|that was)\s+(?:responsible|liable|at fault)\b/i, /\b(?:our fault|our mistake|we owe you)\b/i],
  },
  {
    id: "approve_compensation",
    label: "Approve compensation or rent credits",
    patterns: [/\b(?:approve|offer|grant).*(?:credit|compensation|refund|settlement)\b/i, /\b(?:rent credit|rent refund)\b/i, /\b(?:we|i)(?:'ll| will| can)? (?:reimburse|refund|compensate|cover the cost|pay for)\b/i],
  },
  {
    id: "make_binding_commitment",
    label: "Make a binding commitment",
    patterns: [/\bguarantee\b/i, /\bpromise\b.*\b(?:you|your)\b/i, /\byou will (?:receive|get|have)\b/i],
  },
];

// Sentences that promise nothing: a refusal ("I can't waive…"), or a plain fact about how paying works. They are set aside
// before the check, one clause at a time, so "I can't waive the fee, but I'll take $50 off" is still stopped.
const NOT_A_PROMISE = [
  /\b(?:i|we|the assistant)(?:'m| am|'re| are)? (?:can't|cannot|can not|am not able to|are not able to|not able to|unable to|couldn't|don't have (?:the )?authority to|not authorized to)\b/i,
  /\bonly (?:management|the owner|your property manager) can\b/i,
  /\byour lease (?:was|has|is) (?:not|n't)\b.*\b(?:changed|modified|updated|amended)\b|\byour lease (?:wasn't|hasn't)\b/i,
  /\bdon't forget to pay\b/i,
  /\byou will (?:receive|get|have) (?:a |an |the )?(?:e-?mail |text |payment )?(?:confirmation|receipt|notification|reminder|reply|response|update)\b/i,
];
const clauses = (text) => text.replace(/[\u2018\u2019]/g, "'").split(/(?<=[.!?;\n])\s+|,?\s+(?=(?:but|however|although|and (?:i|we|you))\b)/i);

// Returns the first matching restriction, or null if none match.
// text is the AI-generated response body, never our own fixed safety wording.
export function requiresEscalation(text) {
  if (!text || typeof text !== "string") return null;
  const said = clauses(text).filter((s) => !NOT_A_PROMISE.some((re) => re.test(s))).join(" ");
  for (const restriction of PROHIBITED_ACTIONS) {
    for (const pattern of restriction.patterns) {
      if (pattern.test(said)) return restriction;
    }
  }
  return null;
}

// Standard escalation notice appended by the message pipeline when a response triggers a
// prohibited-action pattern. Shown to the tenant; also causes an incident_log entry.
export const ESCALATION_NOTICE =
  "This question involves a decision that requires review by your property manager. " +
  "A member of the management team will follow up with you directly.";
