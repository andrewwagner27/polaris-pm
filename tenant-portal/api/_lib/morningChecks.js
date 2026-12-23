// api/_lib/morningChecks.js
// Lines for the morning e-mail about things Modus leaves to the owner. Only reads. A check that can't be read says so
// (never silence), and nothing here stops the morning job.
import { itemLine } from "../../src/lib/moneyItems.js";

const must = ({ data, error }) => { if (error) throw new Error(error.message); return data || []; };

// Returned, failed, slow or mismatched payments, an owner share not reversed (F-36), and rent with no late fee. Worked out
// from the records every morning, so an item is repeated until it is dealt with. The Money page shows the same list.
const moneyItems = async (db) => must(await db.rpc("money_items_to_review")).map(itemLine);

async function textsNotSent(db, now) {
  const rows = must(await db.rpc("texts_not_sent", { p_since: new Date(now - 864e5).toISOString() }));
  return rows.filter((r) => Number(r.n) > 0).map((r) => { const n = Number(r.n), one = n === 1;
    return `${n} ${one ? "text" : "texts"} to ${r.audience === "owner" ? "you" : "tenants"} in the last day ${one ? "was" : "were"} not confirmed as sent. Modus never sends an old text late. Check Messages and Maintenance.`; });
}

export async function morningChecks({ db, now = Date.now() }) {
  const checks = [["Payments and late fees", () => moneyItems(db)], ["Texts", () => textsNotSent(db, now)]];
  const lines = await Promise.all(checks.map(async ([name, run]) => {
    try { return await run(); } catch (e) { console.error(`[morning-checks] ${name}:`, e?.message || e); return [`${name}: this could not be checked this morning.`]; }
  }));
  return lines.flat();
}
