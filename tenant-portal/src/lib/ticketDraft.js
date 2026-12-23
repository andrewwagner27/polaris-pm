// Starting point for a maintenance ticket made from a tenant's message. Only a suggestion: management edits it first.
import { assessSeverity } from "../../api/_lib/emergencyRules.js";

export const TICKET_CATEGORIES = [["plumbing", "Plumbing"], ["electrical", "Electrical"], ["hvac", "Heat / AC"], ["appliance", "Appliance"], ["pest", "Pest"], ["other", "Other"]];
export const TICKET_PRIORITIES = [["low", "Low"], ["normal", "Normal"], ["high", "High"], ["urgent", "Urgent"]];

const GUESS = [
  ["appliance", /\b(fridge|refrigerator|freezer|oven|stove|range|dishwasher|washer|washing machine|dryer|microwave)\b/i],
  ["hvac", /\b(no heat|heat(er|ing)?|furnace|thermostat|air condition\w*|a\/?c|hvac|boiler|radiator)\b/i],
  ["plumbing", /\b(leak\w*|drip\w*|water|pipe\w*|toilet|sink|faucet|shower|tub|drain\w*|clog\w*|sewage|plumb\w*)\b/i],
  ["electrical", /\b(outlet\w*|breaker|electric\w*|light switch|lights?|power|spark\w*|wiring)\b/i],
  ["pest", /\b(mouse|mice|rats?|roach\w*|cockroach\w*|bed ?bugs?|ants?|pests?|wasps?)\b/i],
];
const WATER_HEATER = /\bwater heater\b/i;

export function ticketDraft(text) {
  const description = String(text || "").trim();
  if (!description) return { title: "", description: "", category: "", priority: "normal" };
  // The first sentence, cut at a word when it is long.
  let title = description.split(/(?<=[.!?])\s|\n/)[0].trim().replace(/[.!]+$/, "");
  if (title.length > 80) title = `${title.slice(0, 78).replace(/\s+\S*$/, "")}…`;
  title = title[0].toUpperCase() + title.slice(1);
  const category = WATER_HEATER.test(description) ? "plumbing" : GUESS.find(([, re]) => re.test(description))?.[0] || "";
  const level = assessSeverity(description)?.level;
  return { title, description, category, priority: level === "emergency" ? "urgent" : level === "priority" ? "high" : "normal" };
}
