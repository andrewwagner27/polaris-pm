// Which saved bank Pay Rent starts on, and how two entries for one bank account are told apart (F-08, F-09).
// Entries are never merged, hidden or removed here: the tenant sees every one and decides.
const known = (m) => m?.bank_name && m.bank_name !== "Bank" && m.last4 && m.last4 !== "****";
export const sameBank = (a, b) => !!(known(a) && known(b) && a.bank_name.trim().toLowerCase() === b.bank_name.trim().toLowerCase() && a.last4 === b.last4);

// One entry, or several that are all the same bank and last four digits: the newest. Different banks: the tenant picks.
export function startingMethodId(methods) {
  if (!methods?.length || !methods.every((m) => methods.length === 1 || sameBank(m, methods[0]))) return null;
  return [...methods].sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))[0].stripe_payment_method_id;
}
// "Added Dec 4" for entries that otherwise look identical.
export function addedLabel(method, methods) {
  if (!method?.created_at || !methods.some((m) => m !== method && sameBank(m, method))) return "";
  return `Added ${new Date(method.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
}
