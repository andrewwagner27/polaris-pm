import { useCallback, useEffect, useState } from "react";
import { supabase } from "./supabase";
import { C } from "./lib/landlordTheme";
import { describeItem, itemKey, reasonText } from "./lib/moneyItems";

const field = { display: "block", width: "100%", boxSizing: "border-box", minHeight: 44, marginTop: 6, padding: "0 12px", fontSize: 16, borderRadius: 8, border: `1px solid ${C.borderStrong}`, background: C.raised, color: C.text, fontFamily: "inherit" };
const nyDay = (plus = 0) => new Date(Date.now() + plus * 864e5).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const longDay = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
const usd = (cents) => ((Number(cents) || 0) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const when = (d) => new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const box = { background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "16px 18px", marginBottom: 20 };
const btn = { minHeight: 44, padding: "0 16px", borderRadius: 8, fontSize: 13, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" };
const h2 = { fontSize: 15, fontWeight: 600, margin: 0 };
const small = { fontSize: 13, color: C.textSub, lineHeight: 1.6, margin: 0 };
const nyMonth = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }).slice(0, 7);
// From the 18th on, the month being collected is the next one: rent can be paid early.
const startMonth = () => { const [y, m] = nyMonth().split("-").map(Number), d = Number(new Date().toLocaleDateString("en-US", { timeZone: "America/New_York", day: "numeric" })); return shift(`${y}-${String(m).padStart(2, "0")}`, d >= 18 ? 1 : 0); };
const shift = (ym, by) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7); };
const label = (ym) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

function useReview() {
  const [s, setS] = useState({ items: null, check: null, failed: false });
  const load = useCallback(() => Promise.all([supabase.rpc("money_items_to_review"), supabase.rpc("money_check_latest")])
    .then(([i, c]) => setS({ items: i.data || [], check: c.data || null, failed: !!(i.error || c.error) })), []);
  useEffect(() => { load(); }, [load]);
  return { ...s, load, differences: s.check?.lines || [] };
}

// A refused payment: whose problem was it? Moves no money and tells nobody; it only decides when the late-fee rules apply.
function Decide({ id, title, label = "Decide", onDone }) {
  const [open, setOpen] = useState(false), [whose, setWhose] = useState(""), [payBy, setPayBy] = useState(nyDay(5)), [note, setNote] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const save = async () => {
    setBusy(true); setErr("");
    const { error } = await supabase.rpc("review_payment_problem", { p_problem: id, p_decision: whose, p_pay_by: whose === "platform" ? payBy : null, p_note: note });
    setBusy(false);
    if (error) return setErr(error.code === "P0001" ? error.message : "That wasn't saved. Please try again.");
    setOpen(false); setWhose(""); setNote(""); onDone();
  };
  const pick = (v, text) => <label style={{ display: "flex", gap: 10, alignItems: "center", minHeight: 44, fontSize: 14, color: C.text }}><input type="radio" name={`whose-${id}`} checked={whose === v} onChange={() => setWhose(v)} style={{ width: 20, height: 20, flex: "none" }}/>{text}</label>;
  const ready = whose && note.trim().length >= 5 && (whose === "tenant" || payBy);
  return (
    <div style={{ marginTop: 8 }}>
      <button type="button" aria-expanded={open} aria-label={`${label}: ${title}`} onClick={() => setOpen((o) => !o)} style={{ ...btn, background: "transparent", color: C.primary, border: `1px solid ${C.primary}` }}>{open ? "Close" : label}</button>
      {open && (
        <fieldset style={{ border: 0, padding: 0, margin: "10px 0 0" }}>
          <legend style={{ fontSize: 14, fontWeight: 600, color: C.text, padding: 0 }}>Whose problem was it?</legend>
          {pick("platform", "Ours (Modus or Stripe): give them more time")}
          {pick("tenant", "The tenant's bank: the usual late-fee rules apply")}
          {whose === "platform" && <label style={{ display: "block", fontSize: 13, color: C.textSub, margin: "8px 0" }}>New last day to pay<input type="date" value={payBy} min={nyDay()} max={nyDay(31)} onChange={(e) => setPayBy(e.target.value)} style={field}/></label>}
          <label style={{ display: "block", fontSize: 13, color: C.textSub, margin: "8px 0" }}>What happened?<input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} style={field}/></label>
          {whose === "platform" && payBy && <p style={small}>The rent is still owed. If it isn't paid by {longDay(payBy)}, the usual late fee is added the next morning. The tenant isn't told automatically.</p>}
          {err && <p role="alert" style={{ ...small, color: C.red }}>{err}</p>}
          <button type="button" disabled={busy || !ready} onClick={save} style={{ ...btn, marginTop: 8, border: "none", background: C.primary, color: "#fff", opacity: ready ? 1 : 0.5 }}>{busy ? "Saving…" : "Save decision"}</button>
        </fieldset>
      )}
    </div>
  );
}

const STATE = { open: "Waiting for you", decided: "Decided", paid_since: "Paid since", nothing_owed: "Nothing owed now" };
function ProblemHistory({ version, onDone }) {
  const [got, setGot] = useState({ rows: null, failed: false });
  useEffect(() => { let live = true; supabase.rpc("payment_problem_history").then(({ data, error }) => { if (live) setGot({ rows: data || [], failed: !!error }); }); return () => { live = false; }; }, [version]);
  if (got.failed) return <p role="alert" style={{ ...small, color: C.red, marginBottom: 20 }}>The record of refused payments couldn't be loaded.</p>;
  if (!got.rows?.length) return null;
  return (
    <details style={box}>
      <summary style={{ ...h2, cursor: "pointer", minHeight: 28 }}>Refused payments, last 90 days</summary>
      {got.rows.map((r) => { const last = r.decisions?.at(-1), name = `Unit ${r.unit_number || "?"}, ${usd(r.amount_cents)}`; return (
        <div key={r.id} style={{ borderTop: `1px solid ${C.border}`, padding: "12px 0", marginTop: 8 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>{name} · {r.state === "open" && r.category === "tenant" ? "Not paid yet" : STATE[r.state]}</div>
          <p style={{ ...small, overflowWrap: "anywhere" }}>{when(r.attempted_at)}{r.tenant_name ? `, ${r.tenant_name}` : ""}: {reasonText(r.code)}.</p>
          {last && <p style={{ ...small, overflowWrap: "anywhere" }}>{last.decision === "platform" ? `Our problem, more time until ${longDay(last.pay_by)}` : "The tenant's bank, usual rules"}. {last.note} ({when(last.at)})</p>}
          {r.state === "decided" && <Decide id={r.id} title={name} label="Change decision" onDone={onDone}/>}
        </div>); })}
    </details>
  );
}

// Home: one line that stays until the items are dealt with.
export function MoneyReviewNotice({ className }) {
  const { items, differences, failed } = useReview();
  const n = (items?.length || 0) + differences.length;
  if (!n && !failed) return null;
  return (
    <section className={className} role="alert" aria-label="Payments to review" style={{ ...box, marginBottom: 0, borderColor: `${C.red}55` }}>
      <h2 style={{ ...h2, color: C.red, marginBottom: 6 }}>{failed ? "Payments couldn't be checked" : n === 1 ? "1 payment item needs you" : `${n} payment items need you`}</h2>
      <p style={small}>{items?.slice(0, 3).map((r) => describeItem(r).title).join(". ")}{items?.length ? ". " : ""}<a href="/landlord/financials" style={{ color: C.primary, fontWeight: 600 }}>Open Money</a></p>
    </section>
  );
}

function Position() {
  const [month, setMonth] = useState(startMonth), [got, setGot] = useState({});
  useEffect(() => { let live = true; supabase.rpc("rent_position", { p_month: month }).then(({ data, error }) => { if (live) setGot({ month, data, error }); }); return () => { live = false; }; }, [month]);
  const p = got.month === month ? got.data : null, err = got.month === month && !!got.error;
  const rows = p && [
    ["Rent owed for the month", p.rent_owed_cents, `${p.homes} ${p.homes === 1 ? "home" : "homes"}`], ["Submitted online", p.submitted_online_cents, `${p.online_payments} ${p.online_payments === 1 ? "payment" : "payments"}`],
    ["Still processing", p.pending_cents], ["Cleared online", p.settled_online_cents], ["Rent covered, all methods", p.covered_cents, "online, checks and credits"], ["Rent still unpaid", p.unpaid_cents, Number(p.pending_cents) ? "includes payments still processing" : ""],
    ["Didn't go through", p.failed_cents], ["Returned or refunded", p.returned_cents], ["Management fee earned online", p.fee_earned_cents], ["Sent to the owner in Stripe", p.sent_to_owner_cents, "bank deposit follows in about 2 business days"],
    ["Owner share still to come", p.owner_waiting_cents], ["Stripe's fees, paid by Modus", p.stripe_cost_cents],
  ];
  return (
    <details style={box}>
      <summary style={{ ...h2, cursor: "pointer", minHeight: 28 }}>Daily rent check</summary>
      <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "12px 0" }}>
        <button type="button" aria-label="Previous month" onClick={() => setMonth((m) => shift(m, -1))} style={{ ...btn, background: "transparent", color: C.text, border: `1px solid ${C.borderStrong}` }}>‹</button>
        <strong style={{ fontSize: 14, minWidth: 130, textAlign: "center" }}>{label(month)}</strong>
        <button type="button" aria-label="Next month" onClick={() => setMonth((m) => shift(m, 1))} style={{ ...btn, background: "transparent", color: C.text, border: `1px solid ${C.borderStrong}` }}>›</button>
      </div>
      {err ? <p role="alert" style={{ ...small, color: C.red }}>These figures couldn't be loaded. Please try again.</p> : !rows ? <p style={small}>Loading…</p> : (
        <dl style={{ margin: 0 }}>{rows.map(([k, v, note]) => (
          <div key={k} style={{ display: "flex", justifyContent: "space-between", gap: 12, borderTop: `1px solid ${C.border}`, padding: "8px 0", fontSize: 14 }}>
            <dt>{k}{note ? <span style={{ display: "block", fontSize: 12, color: C.textSub }}>{note}</span> : null}</dt><dd style={{ margin: 0, fontWeight: 600, whiteSpace: "nowrap" }}>{usd(v)}</dd>
          </div>))}
        </dl>
      )}
    </details>
  );
}

function PauseSwitch() {
  const [s, setS] = useState(null), [open, setOpen] = useState(false), [reason, setReason] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  useEffect(() => { supabase.rpc("online_payments_status").then(({ data }) => setS(data)); }, []);
  if (!s) return null;
  const save = async () => {
    setBusy(true); setErr("");
    const { data, error } = await supabase.rpc("set_online_payments_paused", { p_paused: !s.paused, p_reason: reason });
    setBusy(false);
    if (error) return setErr("That wasn't saved. Please try again.");
    setS(data); setOpen(false); setReason("");
  };
  return (
    <section aria-label="Online payments" style={{ ...box, ...(s.paused ? { borderColor: `${C.red}55` } : {}) }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ minWidth: 0 }}>
          <h2 style={{ ...h2, color: s.paused ? C.red : C.text }}>{s.paused ? "Online payments are paused" : "Online payments are on"}</h2>
          <p style={small}>{s.paused ? `Since ${when(s.changed_at)}: ${s.reason}. Payments already sent still update.` : "Pause them only if something is seriously wrong."}</p>
        </div>
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} style={{ ...btn, background: "transparent", color: s.paused ? C.primary : C.red, border: `1px solid ${s.paused ? C.primary : C.red}` }}>{s.paused ? "Resume payments" : "Pause new payments"}</button>
      </div>
      {open && (
        <div style={{ marginTop: 12 }}>
          <p style={small}>{s.paused ? "Tenants will be able to pay online again straight away." : "Tenants can't start a new online payment until you resume. Nothing already sent is canceled. Tenants aren't told automatically."}</p>
          <label style={{ display: "block", fontSize: 13, color: C.textSub, margin: "8px 0" }}>Why?
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} style={{ display: "block", width: "100%", boxSizing: "border-box", minHeight: 44, marginTop: 6, padding: "0 12px", fontSize: 16, borderRadius: 8, border: `1px solid ${C.borderStrong}`, background: C.raised, color: C.text, fontFamily: "inherit" }}/>
          </label>
          {err && <p role="alert" style={{ ...small, color: C.red }}>{err}</p>}
          <button type="button" disabled={busy || reason.trim().length < 5} onClick={save} style={{ ...btn, border: "none", background: s.paused ? C.primary : C.red, color: "#fff", opacity: reason.trim().length < 5 ? 0.5 : 1 }}>{busy ? "Saving…" : s.paused ? "Yes, resume" : "Yes, pause new payments"}</button>
        </div>
      )}
    </section>
  );
}

export default function MoneyReview() {
  const { items, differences, check, failed, load } = useReview(), [version, setVersion] = useState(0);
  const n = (items?.length || 0) + differences.length, decided = () => { load(); setVersion((v) => v + 1); };
  return (
    <>
      {failed && <section role="alert" style={{ ...box, borderColor: `${C.red}55` }}><p style={{ ...small, color: C.red }}>The list of payments to review couldn't be loaded.</p><button type="button" onClick={load} style={{ ...btn, marginTop: 8, background: "transparent", color: C.text, border: `1px solid ${C.borderStrong}` }}>Try again</button></section>}
      {n > 0 && (
        <section role="alert" aria-label="Payments to review" style={{ ...box, borderColor: `${C.red}55` }}>
          <h2 style={{ ...h2, color: C.red }}>{n === 1 ? "1 item needs you" : `${n} items need you`}</h2>
          <p style={small}>Each one stays here until it is dealt with. Modus never moves money for these by itself.</p>
          {(items || []).map((r) => { const d = describeItem(r); return (
            <div key={itemKey(r)} style={{ borderTop: `1px solid ${C.border}`, padding: "12px 0" }}>
              <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>{d.title}</div>
              <p style={small}>{d.text}{r.property_name ? ` ${r.property_name}.` : ""}</p>
              <p style={{ ...small, color: C.text }}><strong>What to do:</strong> {d.action}</p>
              {r.stripe_payment_intent_id && <a href={`https://dashboard.stripe.com/payments/${encodeURIComponent(r.stripe_payment_intent_id)}`} target="_blank" rel="noreferrer" style={{ display: "inline-flex", alignItems: "center", minHeight: 44, fontSize: 13, fontWeight: 600, color: C.primary }}>Open in Stripe</a>}
              {r.problem_id && r.item !== "problem_tenant" && <Decide id={r.problem_id} title={d.title} onDone={decided}/>}
            </div>); })}
          {differences.map((l) => <p key={l} style={{ ...small, borderTop: `1px solid ${C.border}`, padding: "12px 0", overflowWrap: "anywhere" }}>{l} <span>Checked {when(check.checked_at)}.</span></p>)}
        </section>
      )}
      <ProblemHistory version={version} onDone={decided}/>
      <Position/>
      <PauseSwitch/>
    </>
  );
}
