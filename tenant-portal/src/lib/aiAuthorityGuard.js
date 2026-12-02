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
    patterns: [/\bwai[vn]e\b.*\brent\b/i, /\bwai[vn]e\b.*\bfee\b/i, /\bno\s+late\s+fee\b/i, /\bdrop.*(?:charge|fee|rent)\b/i],
  },
  {
    id: "grant_extension",
    label: "Grant a payment extension",
    patterns: [/\bextend.*(?:due date|deadline|payment)\b/i, /\b(?:give|grant).*(?:extension|more time)\b/i],
  },
  {
    id: "modify_lease",
    label: "Modify lease terms",
    patterns: [/\b(?:amend|modify|change|amended|modified|changed|updated).*lease\b/i, /\blease.*(?:amendment|modification)\b/i, /\byour lease.*(?:updated|changed|modified|amended)\b/i],
  },
  {
    id: "approve_termination",
    label: "Approve lease termination",
    patterns: [/\b(?:approve|allow|permit).*(?:early termination|break.*lease|vacate early)\b/i, /\byou can.*move out early\b/i, /\byou can break your lease\b/i],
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
    patterns: [/\b(?:approve|offer|grant).*(?:credit|compensation|refund|settlement)\b/i, /\b(?:rent credit|rent refund)\b/i],
  },
  {
    id: "make_binding_commitment",
    label: "Make a binding commitment",
    patterns: [/\bguarantee\b/i, /\bpromise\b.*\b(?:you|your)\b/i, /\byou will (?:receive|get|have)\b/i],
  },
];

// Returns the first matching restriction, or null if none match.
// text is the AI-generated response body.
export function requiresEscalation(text) {
  if (!text || typeof text !== "string") return null;
  for (const restriction of PROHIBITED_ACTIONS) {
    for (const pattern of restriction.patterns) {
      if (pattern.test(text)) return restriction;
    }
  }
  return null;
}

// Standard escalation notice appended by the message pipeline when a response triggers a
// prohibited-action pattern. Shown to the tenant; also causes an incident_log entry.
export const ESCALATION_NOTICE =
  "This question involves a decision that requires review by your property manager. " +
  "A member of the management team will follow up with you directly.";
