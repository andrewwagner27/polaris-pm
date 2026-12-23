// Insurance & taxes: each property's insurance policies and property tax bills, what's due next, a link to pay on the
// insurer's or county's own site, and "Mark paid", which records the expense in the books and moves the bill to its
// next due date (property_bill_mark_paid). Reminders are e-mailed and texted by the morning job (api/_lib/propertyBillReminders.js).
import { useState, useEffect, useCallback } from "react";
import { supabase } from "./supabase";
import LandlordLayout from "./LandlordLayout";
import { usePageState, usePageLoading, preloadPage } from "./lib/pageState";
import { registerPreload } from "./lib/preload";
import { PrimaryBtn, GhostBtn } from "./ui/Button";
import { todayNY, parseDollarsToCents, fmtCents } from "./lib/accounting";
import { BILL_KINDS, FREQUENCIES, kindLabel, frequencyLabel, billRowFromForm, dueStatus, coverageStatus, fmtDate } from "./lib/propertyBills";
import { C } from "./lib/landlordTheme";

const TONE = { red: C.red, amber: C.amber, muted: C.textMuted };
const input = { width: "100%", boxSizing: "border-box", minHeight: 40, padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface2 || C.surface, color: C.text, fontSize: 14, fontFamily: "var(--m-font)" };
const label = { display: "block", fontSize: 12, color: C.textSub, margin: "12px 0 4px" };

function Modal({ title, onClose, children }) {
  return (
    <div role="dialog" aria-modal="true" aria-label={title} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.75)", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={onClose}>
      <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, width: 500, maxWidth: "100%", maxHeight: "90vh", overflowY: "auto" }} onClick={(e) => e.stopPropagation()}>
        <div style={{ padding: "18px 22px 14px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ fontSize: 15, fontWeight: 600, color: C.text }}>{title}</div>
          <button type="button" aria-label="Close" onClick={onClose} style={{ background: "none", border: "none", fontSize: 16, cursor: "pointer", color: C.textSub }}>✕</button>
        </div>
        <div style={{ padding: "6px 22px 20px" }}>{children}</div>
      </div>
    </div>
  );
}

function BillForm({ bill, properties, onClose, onSaved }) {
  const [f, setF] = useState(() => bill?.id
    ? { ...bill, amount: bill.amount_cents ? (bill.amount_cents / 100).toFixed(2) : "", coverage_ends: bill.coverage_ends || "", provider: bill.provider || "", reference: bill.reference || "", pay_url: bill.pay_url || "", notes: bill.notes || "" }
    : { property_id: properties.length === 1 ? properties[0].id : "", kind: "insurance", name: "", provider: "", reference: "", amount: "", next_due: "", frequency: "annual", coverage_ends: "", pay_url: "", notes: "" });
  const [error, setError] = useState(""), [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  async function save() {
    const { row, error: bad } = billRowFromForm(f);
    if (bad) { setError(bad); return; }
    setSaving(true); setError("");
    const q = bill?.id ? supabase.from("property_bills").update(row).eq("id", bill.id) : supabase.from("property_bills").insert(row);
    const { error: err } = await q;
    setSaving(false);
    if (err) { setError(err.message); return; }
    onSaved();
  }
  const ins = f.kind === "insurance";
  return (
    <Modal title={bill?.id ? "Edit" : "Add insurance or property tax"} onClose={onClose}>
      <label style={label} htmlFor="bill-property">Property</label>
      <select id="bill-property" style={input} value={f.property_id} onChange={set("property_id")}>
        <option value="">Choose a property</option>
        {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <label style={label} htmlFor="bill-kind">Type</label>
      <select id="bill-kind" style={input} value={f.kind} onChange={set("kind")}>
        {BILL_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
      </select>
      <label style={label} htmlFor="bill-name">Name</label>
      <input id="bill-name" style={input} value={f.name} onChange={set("name")} placeholder={ins ? "Building insurance" : "2027 county property tax"} />
      <label style={label} htmlFor="bill-provider">{ins ? "Insurance company" : "Tax office"}</label>
      <input id="bill-provider" style={input} value={f.provider} onChange={set("provider")} placeholder={ins ? "Company name" : "County or town"} />
      <label style={label} htmlFor="bill-reference">{ins ? "Policy number" : "Parcel or account number"}</label>
      <input id="bill-reference" style={input} value={f.reference} onChange={set("reference")} />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <div><label style={label} htmlFor="bill-amount">Amount each time ($)</label>
          <input id="bill-amount" style={input} inputMode="decimal" value={f.amount} onChange={set("amount")} placeholder="2400.00" /></div>
        <div><label style={label} htmlFor="bill-due">Next due date</label>
          <input id="bill-due" type="date" style={input} value={f.next_due} onChange={set("next_due")} /></div>
      </div>
      <label style={label} htmlFor="bill-frequency">How often</label>
      <select id="bill-frequency" style={input} value={f.frequency} onChange={set("frequency")}>
        {FREQUENCIES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
      </select>
      {ins && <>
        <label style={label} htmlFor="bill-coverage">Coverage ends (renewal date)</label>
        <input id="bill-coverage" type="date" style={input} value={f.coverage_ends} onChange={set("coverage_ends")} />
      </>}
      <label style={label} htmlFor="bill-url">Payment website (optional)</label>
      <input id="bill-url" style={input} value={f.pay_url} onChange={set("pay_url")} placeholder="https://…" />
      <label style={label} htmlFor="bill-notes">Notes (optional)</label>
      <textarea id="bill-notes" style={{ ...input, minHeight: 64 }} value={f.notes} onChange={set("notes")} />
      {error && <div role="alert" style={{ color: C.red, fontSize: 13, marginTop: 12 }}>{error}</div>}
      <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 18 }}>
        <GhostBtn onClick={onClose}>Cancel</GhostBtn>
        <PrimaryBtn onClick={save} disabled={saving}>{saving ? "Saving…" : "Save"}</PrimaryBtn>
      </div>
    </Modal>
  );
}

function MarkPaid({ bill, onClose, onSaved }) {
  const today = todayNY();
  const [paidOn, setPaidOn] = useState(today), [amount, setAmount] = useState(bill.amount_cents ? (bill.amount_cents / 100).toFixed(2) : "");
  const [error, setError] = useState(""), [saving, setSaving] = useState(false);
  async function save() {
    const cents = parseDollarsToCents(amount);
    if (cents == null) { setError("Enter the amount you paid."); return; }
    if (!paidOn || paidOn > today) { setError("Enter the date you paid, not in the future."); return; }
    setSaving(true); setError("");
    const { error: err } = await supabase.rpc("property_bill_mark_paid", { p_bill: bill.id, p_paid_on: paidOn, p_amount_cents: cents });
    setSaving(false);
    if (err) { setError(err.message); return; }
    onSaved();
  }
  return (
    <Modal title={`Mark paid: ${bill.name}`} onClose={onClose}>
      <p style={{ fontSize: 13, color: C.textSub, lineHeight: 1.5 }}>
        For the payment due {fmtDate(bill.next_due)}. This records it as a {kindLabel(bill.kind).toLowerCase()} expense in your books
        {bill.frequency === "once" ? " and closes the bill." : ` and moves the bill to its next due date (${frequencyLabel(bill.frequency).toLowerCase()}).`} It doesn't send any money.
      </p>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <div><label style={label} htmlFor="paid-on">Date paid</label>
          <input id="paid-on" type="date" max={today} style={input} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></div>
        <div><label style={label} htmlFor="paid-amount">Amount paid ($)</label>
          <input id="paid-amount" inputMode="decimal" style={input} value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
      </div>
      {error && <div role="alert" style={{ color: C.red, fontSize: 13, marginTop: 12 }}>{error}</div>}
      <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 18 }}>
        <GhostBtn onClick={onClose}>Cancel</GhostBtn>
        <PrimaryBtn onClick={save} disabled={saving}>{saving ? "Saving…" : "Mark paid"}</PrimaryBtn>
      </div>
    </Modal>
  );
}

function BillCard({ bill, history, today, onPay, onEdit, onArchive }) {
  const due = dueStatus(bill, today), cov = coverageStatus(bill, today);
  const [open, setOpen] = useState(false);
  return (
    <div data-bill={bill.id} style={{ border: `1px solid ${C.border}`, borderRadius: 10, padding: "14px 16px", background: C.surface, marginBottom: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 12, color: C.textMuted }}>{kindLabel(bill.kind)} · {frequencyLabel(bill.frequency)}</div>
          <div style={{ fontSize: 15, fontWeight: 600, color: C.text, marginTop: 2 }}>{bill.name}</div>
          <div style={{ fontSize: 13, color: C.textSub, marginTop: 2 }}>{[bill.provider, bill.reference && `#${bill.reference}`].filter(Boolean).join(" · ") || "\u00a0"}</div>
        </div>
        <div style={{ textAlign: "right", marginLeft: "auto" }}>
          <div style={{ fontSize: 15, fontWeight: 600, color: C.text, fontVariantNumeric: "tabular-nums" }}>{bill.amount_cents ? fmtCents(bill.amount_cents) : "Amount not set"}</div>
          <div style={{ fontSize: 13, fontWeight: 500, color: TONE[due.tone], marginTop: 2 }}>{due.text}</div>
          {cov && <div style={{ fontSize: 12, color: TONE[cov.tone], marginTop: 2 }}>{cov.text}</div>}
        </div>
      </div>
      {bill.notes && <div style={{ fontSize: 13, color: C.textSub, marginTop: 8, whiteSpace: "pre-wrap" }}>{bill.notes}</div>}
      <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
        {bill.pay_url && <a href={bill.pay_url} target="_blank" rel="noopener noreferrer" className="t-btn" style={{ fontSize: 13, minHeight: 36, padding: "0 14px", display: "inline-flex", alignItems: "center", borderRadius: 8, border: `1px solid ${C.border}`, color: C.text, textDecoration: "none" }}>Pay on their site ↗</a>}
        <PrimaryBtn small onClick={onPay}>Mark paid</PrimaryBtn>
        <GhostBtn small onClick={onEdit}>Edit</GhostBtn>
        {history.length > 0 && <GhostBtn small onClick={() => setOpen((o) => !o)}>{open ? "Hide history" : `History (${history.length})`}</GhostBtn>}
        <GhostBtn small danger onClick={onArchive}>Remove</GhostBtn>
      </div>
      {open && (
        <ul style={{ margin: "10px 0 0", padding: 0, listStyle: "none", fontSize: 13, color: C.textSub }}>
          {history.map((h) => <li key={h.id} style={{ padding: "4px 0" }}>Paid {fmtCents(h.amount_cents)} on {fmtDate(h.paid_on)} (due {fmtDate(h.due_date)})</li>)}
        </ul>
      )}
    </div>
  );
}

const readBills = () => Promise.all([
  supabase.from("property_bills").select("*").is("archived_at", null).order("next_due"),
  supabase.from("properties").select("id, name").order("name"),
  supabase.from("property_bill_payments").select("id, bill_id, due_date, paid_on, amount_cents").order("paid_on", { ascending: false }),
]);
registerPreload("landlord", () => preloadPage("l.bills", async () => {
  const [b, p, h] = await readBills();
  return b.error || p.error || h.error ? null : { bills: b.data || [], properties: p.data || [], payments: h.data || [] };
}));

export default function LandlordBills() {
  const today = todayNY();
  const [bills, setBills] = usePageState("l.bills.bills", []), [properties, setProperties] = usePageState("l.bills.properties", []), [payments, setPayments] = usePageState("l.bills.payments", []);
  const [loading, setLoading] = usePageLoading("l.bills"), [error, setError] = useState(""), [notInstalled, setNotInstalled] = useState(false);
  const [editing, setEditing] = useState(null), [paying, setPaying] = useState(null);

  const load = useCallback(async () => {
    const [b, p, h] = await readBills();
    if (b.error) {
      if (["42P01", "PGRST205"].includes(b.error.code)) setNotInstalled(true); else setError(b.error.message);
    } else { setBills(b.data || []); setNotInstalled(false); setError(""); }
    if (!p.error) setProperties(p.data || []);
    if (!h.error) setPayments(h.data || []);
    setLoading(false);
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load, same pattern as the other landlord pages
  useEffect(() => { load(); }, [load]);

  async function archive(bill) {
    if (!window.confirm(`Remove "${bill.name}"? Payments already recorded stay in your books.`)) return;
    const { error: err } = await supabase.from("property_bills").update({ archived_at: new Date().toISOString() }).eq("id", bill.id);
    if (err) setError(err.message); else load();
  }

  const byProperty = properties.map((p) => ({ p, list: bills.filter((b) => b.property_id === p.id) })).filter((g) => g.list.length);
  const soon = bills.filter((b) => dueStatus(b, today).tone !== "muted").length;

  return (
    <LandlordLayout>
      <div className="l-page">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 20, flexWrap: "wrap", gap: 12 }}>
          <div>
            <h1 style={{ margin: 0, fontSize: "var(--m-fs-title)", fontWeight: 600, color: C.text }}>Insurance &amp; taxes</h1>
            <p style={{ margin: "4px 0 0", fontSize: 13, color: C.textMuted }}>
              {bills.length ? `${bills.length} tracked${soon ? ` · ${soon} due within 30 days` : ""}. You'll get an e-mail and a text 30, 15 and 7 days before each due date.` : "Track each property's insurance and property tax, and get reminded before they're due."}
            </p>
          </div>
          {!notInstalled && <PrimaryBtn onClick={() => setEditing({})}>+ Add</PrimaryBtn>}
        </div>
        {error && <div role="alert" style={{ marginBottom: 16, padding: "10px 14px", borderRadius: 8, border: `1px solid ${C.border}`, color: C.red, fontSize: 13 }}>{error}</div>}
        {loading ? <div className="m-late" style={{ color: C.textMuted, fontSize: 14, padding: 32, textAlign: "center" }}>Loading…</div>
          : notInstalled ? <div style={{ color: C.textSub, fontSize: 14, padding: 24, border: `1px dashed ${C.border}`, borderRadius: 10 }}>Insurance &amp; taxes isn't switched on yet.</div>
          : !bills.length ? <div style={{ color: C.textSub, fontSize: 14, padding: 24, border: `1px dashed ${C.border}`, borderRadius: 10 }}>Nothing tracked yet. Add your building insurance and property tax to get reminders before they're due.</div>
          : byProperty.map(({ p, list }) => (
            <section key={p.id} style={{ marginBottom: 22 }}>
              <h2 style={{ fontSize: 13, fontWeight: 600, color: C.textSub, letterSpacing: "0.04em", textTransform: "uppercase", margin: "0 0 10px" }}>{p.name}</h2>
              {list.map((b) => <BillCard key={b.id} bill={b} today={today} history={payments.filter((h) => h.bill_id === b.id)}
                onPay={() => setPaying(b)} onEdit={() => setEditing(b)} onArchive={() => archive(b)} />)}
            </section>
          ))}
      </div>
      {editing && <BillForm bill={editing} properties={properties} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
      {paying && <MarkPaid bill={paying} onClose={() => setPaying(null)} onSaved={() => { setPaying(null); load(); }} />}
    </LandlordLayout>
  );
}
