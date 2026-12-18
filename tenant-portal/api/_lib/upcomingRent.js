// api/_lib/upcomingRent.js
// Creates the rent charges due in the next month, every morning (daily-recap job). a2_generate_charges writes each
// month once, so repeating it is safe. Tenants can pay 10 days early (a2_pay_rent_internal), so a charge must exist
// well before the 1st. A failure is e-mailed to management instead of showing tenants "Nothing to pay". Never throws.
const DAYS_AHEAD = 31;

export function upcomingRentDate(now = new Date()) {
  return new Date(now.getTime() + DAYS_AHEAD * 24 * 3600e3).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

export async function createUpcomingRent({ db, send, to, now = new Date() }) {
  const asOf = upcomingRentDate(now);
  let problem;
  try {
    const { data, error } = await db.rpc("a2_generate_charges", { p_as_of: asOf });
    if (!error) {
      const created = (data || []).filter((r) => r.outcome === "created").length;
      console.log("[upcoming-rent]", { asOf, created });
      return { ok: true, created };
    }
    problem = error.message;
  } catch (e) { problem = e?.message || String(e); }
  console.error("[upcoming-rent] failed:", problem);
  const text = `Modus could not create upcoming rent charges today. Until this is fixed, tenants may see "Nothing to pay right now" for next month's rent. It will try again tomorrow morning.`;
  try {
    await send({ to, subject: "Action needed: upcoming rent was not created", text, html: `<p>${text}</p>`, idempotencyKey: `upcoming-rent-failed/${asOf}` });
  } catch (e) { console.error("[upcoming-rent] alert failed:", e?.message || e); }
  return { ok: false };
}
