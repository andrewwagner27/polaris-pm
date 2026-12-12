// Household lease section on the landlord tenant page (Lease tab).
// The lease is the household: its dates, its ONE rent obligation, every tenant on it, its shared documents.
// All changes go through the landlord-only lease_* functions (STAGED_20261208000000_lease_households.sql);
// before that migration is applied this section renders nothing and the existing Lease tab is unchanged.
import { useState, useEffect, useCallback } from "react";
import { supabase } from "./supabase";
import { portalStatus, lastUnfinished } from "./lib/portalStatus";
import { usePageState } from "./lib/pageState";
import { PrimaryBtn, GhostBtn } from "./ui/Button";
import { DARK as C } from "./lib/tokens";
import { getSignedStorageUrl } from "./storageUtils";
import { functionErrorMessage } from "./lib/functionError";

const today = () => new Date().toLocaleDateString("en-CA");
const fmtDate = (d) => d ? new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—";
const money = (n) => n == null ? "—" : `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const DOC_CATEGORIES = [["lease", "Lease agreement"], ["addendum", "Addendum"], ["renewal", "Renewal"], ["move_in", "Move-in"], ["notice", "Notice"], ["rules", "Property rules"], ["other", "Other"]];

function leaseStatus(lease, isCurrent, t = today()) {
  if (!lease) return { label: "No lease", color: C.textMuted };
  if (lease.start_date > t) return { label: "Upcoming", color: C.amber };
  if (lease.end_date && lease.end_date < t) return isCurrent ? { label: "Month-to-month", color: C.amber } : { label: "Ended", color: C.textMuted };
  return { label: "Active", color: C.green };
}

const card = { background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: "18px 20px" };
const label = { fontSize: 12, fontWeight: 600, color: C.textSub, display: "block", marginBottom: 5 };
const input = { width: "100%", minHeight: 40, padding: "8px 12px", fontSize: 13, border: `1px solid ${C.borderStrong}`, borderRadius: 7, background: C.raised, color: C.text, boxSizing: "border-box", fontFamily: "var(--m-font)" };
function Field({ name, children }) { return <label style={{ display: "block" }}><span style={label}>{name}</span>{children}</label>; }

export default function LeaseHousehold({ tenant, unit, property, onChanged, onMode }) {
  const [state, setState] = usePageState(`l.household.${tenant.id}`, { mode: "loading" });
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState({ ok: "", err: "" });
  const [form, setForm] = useState(null);     // which inline form is open: "dates" | "end" | "renew" | "create" | "invite" | "doc"
  const [f, setF] = useState({});
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));

  const fetchState = useCallback(async () => {
    const cur = await supabase.rpc("my_current_lease", { p_tenant: tenant.id });
    if (cur.error) { onMode?.(false); return { mode: "off" }; }   // migration not applied: legacy Lease tab only
    onMode?.(true);
    const [leases, unitTenants] = await Promise.all([
      supabase.from("leases").select("id, start_date, end_date, created_at, lease_tenants(tenant_id, joined_at, tenants(id, name, email, user_id, archived, invite_sent_at))")
        .eq("unit_id", unit.id).order("start_date", { ascending: false }),
      supabase.from("tenants").select("id, name, email, user_id, archived").eq("unit_id", unit.id).eq("archived", false).order("name"),
    ]);
    const all = leases.data || [];
    const current = all.find((l) => l.id === cur.data) || null;
    const leaseIds = all.map((l) => l.id);
    const [rent, docs] = await Promise.all([
      current ? supabase.from("recurring_charges").select("id, amount, start_date, end_date, category").eq("lease_id", current.id) : { data: [] },
      supabase.from("shared_documents").select("id, audience, lease_id, property_id, title, category, storage_path, created_at")
        .or([leaseIds.length ? `lease_id.in.(${leaseIds.join(",")})` : null, property?.id ? `property_id.eq.${property.id}` : null].filter(Boolean).join(","))
        .order("created_at", { ascending: false }),
    ]);
    return ({ mode: "ready", current, past: all.filter((l) => l.id !== current?.id), unitTenants: unitTenants.data || [],
      rent: (rent.data || []).filter((r) => /^rent/i.test(r.category || "")), docs: docs.error ? [] : docs.data || [] });
  }, [tenant.id, unit?.id, property?.id]);   // eslint-disable-line react-hooks/exhaustive-deps -- onMode is a setState from the parent
  const load = async () => setState(await fetchState());

  useEffect(() => {
    if (!unit?.id) return;
    let live = true;
    fetchState().then((s) => { if (live) setState(s); });
    return () => { live = false; };
  }, [fetchState, unit?.id]);

  async function act(name, fn, okText) {
    setBusy(name); setMsg({ ok: "", err: "" });
    try {
      const { error } = await fn();
      if (error) throw error;
      setMsg({ ok: okText, err: "" }); setForm(null); setF({});
      await load(); onChanged?.();
    } catch (e) {
      setMsg({ ok: "", err: e?.message || (await functionErrorMessage(e)) || "That didn’t work. Nothing was changed." });
    } finally { setBusy(""); }
  }

  if (state.mode !== "ready") return null;
  const { current, past, unitTenants, rent, docs } = state;
  const members = (current?.lease_tenants || []).map((m) => ({ ...m.tenants, joined_at: m.joined_at })).filter((m) => m.id);
  const notOnLease = unitTenants.filter((t) => !members.some((m) => m.id === t.id));
  const status = leaseStatus(current, true);
  const leaseDocs = docs.filter((d) => current && d.lease_id === current.id);
  const propertyDocs = docs.filter((d) => d.audience === "property");
  const monthly = rent.find((r) => !r.end_date || r.end_date >= today())?.amount ?? rent[0]?.amount;

  async function uploadDoc() {
    const file = f.file;
    if (!file || file.type !== "application/pdf") { setMsg({ ok: "", err: "Choose a PDF file." }); return; }
    if (file.size > 20 * 1024 * 1024) { setMsg({ ok: "", err: "The file must be under 20 MB." }); return; }
    if (!(f.title || "").trim()) { setMsg({ ok: "", err: "Give the document a title." }); return; }
    const forProperty = f.audience === "property";
    const owner = forProperty ? property.id : current.id;
    const path = `shared/${owner}/${Date.now()}-${file.name.replace(/[^\w.-]+/g, "_").slice(-80)}`;
    await act("doc", async () => {
      const up = await supabase.storage.from("lease-documents").upload(path, file, { contentType: "application/pdf" });
      if (up.error) return up;
      const row = await supabase.from("shared_documents").insert({ audience: forProperty ? "property" : "lease",
        ...(forProperty ? { property_id: owner } : { lease_id: owner }), title: f.title.trim(), category: f.category || "lease", storage_path: path });
      if (row.error) await supabase.storage.from("lease-documents").remove([path]);   // no orphaned file
      return row;
    }, forProperty ? "Uploaded once — every current household at this property can open it." : "Uploaded once — every tenant on this lease can open it.");
  }
  async function removeDoc(d) {
    if (!window.confirm(`Remove “${d.title}”? Tenants will no longer see it.`)) return;
    await act("rmdoc", async () => {
      const r = await supabase.from("shared_documents").delete().eq("id", d.id);
      if (!r.error) await supabase.storage.from("lease-documents").remove([d.storage_path]);
      return r;
    }, "Document removed.");
  }
  async function openDoc(d) {
    const url = await getSignedStorageUrl("lease-documents", d.storage_path);
    if (url) window.open(url, "_blank", "noopener"); else setMsg({ ok: "", err: "Couldn’t open that document." });
  }
  async function inviteNew() {
    const name = (f.name || "").trim(), email = (f.email || "").trim();
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setMsg({ ok: "", err: "Enter the person’s name and their own email address." }); return; }
    if (members.some((m) => (m.email || "").toLowerCase() === email.toLowerCase())) { setMsg({ ok: "", err: "Each person needs their own email address: this one is already on the lease." }); return; }
    await act("invite", async () => {
      const ins = await supabase.from("tenants").insert({ name, email, unit_id: unit.id, lease_start: current.start_date, lease_end: current.end_date }).select("id").single();
      if (ins.error) return ins;
      const add = await supabase.rpc("lease_add_tenant", { p_lease: current.id, p_tenant: ins.data.id });
      if (add.error) return add;
      if (f.send !== false) {
        const inv = await supabase.functions.invoke("invite-tenant", { body: { tenant_id: ins.data.id, tenant_name: name, tenant_email: email,
          unit_number: unit?.unit_number || "—", property_name: property?.name || "—", landlord_name: "Modus Property Management" } });
        if (inv.error) return { error: { message: `${name} was added to the lease, but the invite wasn’t sent: ${await functionErrorMessage(inv.error)}` } };
      }
      return {};
    }, f.send !== false ? `${name} was added to the lease and invited.` : `${name} was added to the lease (no invite sent yet).`);
  }

  return (
    <div data-lease-household style={{ display: "grid", gap: 14 }}>
      <div style={card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>Household lease · Unit {unit?.unit_number}</div>
          <span data-lease-status style={{ fontSize: 11, fontWeight: 600, color: status.color, border: `1px solid ${status.color}55`, borderRadius: 6, padding: "3px 10px" }}>{status.label}</span>
        </div>
        {msg.ok && <div role="status" style={{ color: C.green, fontSize: 12, marginBottom: 10 }}>✓ {msg.ok}</div>}
        {msg.err && <div role="alert" style={{ color: C.red, fontSize: 12, marginBottom: 10 }}>{msg.err}</div>}

        {!current ? (
          <div>
            <p style={{ fontSize: 13, color: C.textSub, marginBottom: 12 }}>This unit has no lease. Create one for the household: rent, maintenance, messages and documents are shared by everyone on it.</p>
            {form !== "create" ? <PrimaryBtn onClick={() => { setForm("create"); setF({ members: [tenant.id], start: today() }); }}>Create lease</PrimaryBtn> : (
              <div style={{ display: "grid", gap: 10 }}>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 10 }}>
                  <Field name="Start"><input type="date" style={input} value={f.start || ""} onChange={(e) => set("start", e.target.value)} /></Field>
                  <Field name="End (optional)"><input type="date" style={input} value={f.end || ""} onChange={(e) => set("end", e.target.value)} /></Field>
                  <Field name="Monthly rent"><input inputMode="decimal" style={input} value={f.rent || ""} onChange={(e) => set("rent", e.target.value)} placeholder={unit?.rent_amount || "0.00"} /></Field>
                </div>
                <fieldset style={{ border: "none", padding: 0 }}>
                  <legend style={label}>Tenants on this lease</legend>
                  {unitTenants.map((t) => (
                    <label key={t.id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13, color: C.text, minHeight: 32 }}>
                      <input type="checkbox" checked={(f.members || []).includes(t.id)}
                        onChange={(e) => set("members", e.target.checked ? [...(f.members || []), t.id] : (f.members || []).filter((x) => x !== t.id))} />
                      {t.name}
                    </label>
                  ))}
                </fieldset>
                <div style={{ display: "flex", gap: 8 }}>
                  <PrimaryBtn disabled={busy === "create"} onClick={() => act("create", () => supabase.rpc("lease_create", { p_unit: unit.id, p_start: f.start, p_end: f.end || null,
                    p_tenants: f.members || [], p_monthly_rent: f.rent ? Number(f.rent) : null }), "Lease created.")}>{busy === "create" ? "Creating…" : "Create lease"}</PrimaryBtn>
                  <GhostBtn onClick={() => setForm(null)}>Cancel</GhostBtn>
                </div>
              </div>
            )}
          </div>
        ) : (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(140px,1fr))", gap: 12, marginBottom: 14 }}>
              <div><span style={label}>Start</span><span style={{ fontSize: 13, color: C.text }}>{fmtDate(current.start_date)}</span></div>
              <div><span style={label}>End</span><span style={{ fontSize: 13, color: C.text }}>{current.end_date ? fmtDate(current.end_date) : "Open-ended"}</span></div>
              <div><span style={label}>Monthly rent (whole household)</span><span data-lease-rent style={{ fontSize: 13, color: C.text }}>{rent.length ? money(monthly) : "No rent schedule — add Rent under Charges"}</span></div>
            </div>

            <span style={label}>Tenants on this lease ({members.length})</span>
            <div style={{ display: "grid", gap: 6, marginBottom: 12 }}>
              {members.map((m) => (
                <div key={m.id} data-lease-member={m.name} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "8px 12px", background: C.raised, borderRadius: 8, flexWrap: "wrap" }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, color: C.text }}>{m.name}{m.id === tenant.id && <span style={{ color: C.textMuted }}> · this profile</span>}</div>
                    <div style={{ fontSize: 11, color: C.textMuted }}>{{ registered: "Signed up", unfinished: "Setup not finished", invited: "Invite sent", none: "Not invited yet" }[portalStatus(m, lastUnfinished())]}{m.archived ? " · archived" : ""}</div>
                  </div>
                  {members.length > 1 && (
                    <GhostBtn small danger disabled={!!busy} onClick={() => window.confirm(`Remove ${m.name} from this lease? Their payments and messages stay on record; they stop seeing the household's conversation and documents.`)
                      && act("remove", () => supabase.rpc("lease_remove_tenant", { p_lease: current.id, p_tenant: m.id }), `${m.name} was removed from the lease.`)}>Remove</GhostBtn>
                  )}
                </div>
              ))}
            </div>
            <p style={{ fontSize: 11, color: C.textMuted, marginBottom: 12 }}>Rent is one obligation for the whole household. Adding or removing a tenant never changes it.</p>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 6 }}>
              {notOnLease.length > 0 && (
                <>
                  <select aria-label="Tenant to add" style={{ ...input, width: "auto", minWidth: 180 }} value={f.add || ""} onChange={(e) => set("add", e.target.value)}>
                    <option value="">Add a tenant of this unit…</option>
                    {notOnLease.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                  <GhostBtn disabled={!f.add || !!busy} onClick={() => act("add", () => supabase.rpc("lease_add_tenant", { p_lease: current.id, p_tenant: f.add }), "Tenant added to the lease.")}>Add to lease</GhostBtn>
                </>
              )}
              <GhostBtn onClick={() => { setForm(form === "invite" ? null : "invite"); setF({ send: true }); }}>Invite a new co-tenant</GhostBtn>
              <GhostBtn onClick={() => { setForm(form === "dates" ? null : "dates"); setF({ start: current.start_date, end: current.end_date || "" }); }}>Edit dates</GhostBtn>
              <GhostBtn onClick={() => { setForm(form === "renew" ? null : "renew"); setF({ rent: monthly ?? "" }); }}>Renew</GhostBtn>
              <GhostBtn danger onClick={() => { setForm(form === "end" ? null : "end"); setF({ end: current.end_date || today() }); }}>End lease</GhostBtn>
            </div>

            {form === "invite" && (
              <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 10 }}>
                  <Field name="Full name"><input style={input} value={f.name || ""} onChange={(e) => set("name", e.target.value)} /></Field>
                  <Field name="Their own email"><input type="email" style={input} value={f.email || ""} onChange={(e) => set("email", e.target.value)} /></Field>
                </div>
                <label style={{ fontSize: 12, color: C.textSub, display: "flex", gap: 8, alignItems: "center" }}>
                  <input type="checkbox" checked={f.send !== false} onChange={(e) => set("send", e.target.checked)} /> Send the portal invite now
                </label>
                <div style={{ display: "flex", gap: 8 }}><PrimaryBtn disabled={!!busy} onClick={inviteNew}>{busy === "invite" ? "Adding…" : "Add to lease"}</PrimaryBtn><GhostBtn onClick={() => setForm(null)}>Cancel</GhostBtn></div>
              </div>
            )}
            {form === "dates" && (
              <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 10 }}>
                  <Field name="Start"><input type="date" style={input} value={f.start || ""} onChange={(e) => set("start", e.target.value)} /></Field>
                  <Field name="End (blank = open-ended)"><input type="date" style={input} value={f.end || ""} onChange={(e) => set("end", e.target.value)} /></Field>
                </div>
                <div style={{ display: "flex", gap: 8 }}><PrimaryBtn disabled={!!busy} onClick={() => act("dates", () => supabase.rpc("lease_set_dates", { p_lease: current.id, p_start: f.start, p_end: f.end || null }), "Lease dates saved.")}>Save dates</PrimaryBtn><GhostBtn onClick={() => setForm(null)}>Cancel</GhostBtn></div>
              </div>
            )}
            {form === "renew" && (
              <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
                <p style={{ fontSize: 12, color: C.textSub }}>Creates a new lease for the same tenants. This lease ends the day before; its payments, balance and conversation stay on record. Rent still owed on this lease is not moved to the new one.</p>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 10 }}>
                  <Field name="New start"><input type="date" style={input} value={f.start || ""} onChange={(e) => set("start", e.target.value)} /></Field>
                  <Field name="New end (optional)"><input type="date" style={input} value={f.end || ""} onChange={(e) => set("end", e.target.value)} /></Field>
                  <Field name="Monthly rent"><input inputMode="decimal" style={input} value={f.rent ?? ""} onChange={(e) => set("rent", e.target.value)} /></Field>
                </div>
                <div style={{ display: "flex", gap: 8 }}><PrimaryBtn disabled={!!busy || !f.start} onClick={() => act("renew", () => supabase.rpc("lease_renew", { p_lease: current.id, p_start: f.start, p_end: f.end || null, p_monthly_rent: f.rent === "" ? null : Number(f.rent) }), "Lease renewed.")}>Renew lease</PrimaryBtn><GhostBtn onClick={() => setForm(null)}>Cancel</GhostBtn></div>
              </div>
            )}
            {form === "end" && (
              <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
                <p style={{ fontSize: 12, color: C.textSub }}>Rent stops after this date: scheduled rent for later months is voided. Rent already due stays owed. Archive tenants who have moved out from their profile.</p>
                <Field name="Last day of the lease"><input type="date" style={{ ...input, maxWidth: 220 }} value={f.end || ""} onChange={(e) => set("end", e.target.value)} /></Field>
                <div style={{ display: "flex", gap: 8 }}><PrimaryBtn color={C.red} disabled={!!busy || !f.end} onClick={() => act("end", () => supabase.rpc("lease_end", { p_lease: current.id, p_end: f.end }), "Lease ended.")}>End lease</PrimaryBtn><GhostBtn onClick={() => setForm(null)}>Cancel</GhostBtn></div>
              </div>
            )}
          </>
        )}
      </div>

      {current && (
        <div style={card}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, gap: 8, flexWrap: "wrap" }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: C.text }}>Shared documents</div>
            <GhostBtn small onClick={() => { setForm(form === "doc" ? null : "doc"); setF({ audience: "lease", category: "lease" }); }}>Upload</GhostBtn>
          </div>
          {form === "doc" && (
            <div style={{ display: "grid", gap: 10, marginBottom: 12 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 10 }}>
                <Field name="Title"><input style={input} value={f.title || ""} onChange={(e) => set("title", e.target.value)} placeholder="Executed lease agreement" /></Field>
                <Field name="Type"><select style={input} value={f.category} onChange={(e) => set("category", e.target.value)}>{DOC_CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
                <Field name="Who can see it"><select style={input} value={f.audience} onChange={(e) => set("audience", e.target.value)}>
                  <option value="lease">Everyone on this lease</option>
                  {property?.id && <option value="property">Every household at {property.name}</option>}
                </select></Field>
              </div>
              <input aria-label="PDF file" type="file" accept="application/pdf" onChange={(e) => set("file", e.target.files?.[0])} style={{ fontSize: 12, color: C.textSub }} />
              <div style={{ display: "flex", gap: 8 }}><PrimaryBtn disabled={!!busy} onClick={uploadDoc}>{busy === "doc" ? "Uploading…" : "Upload once"}</PrimaryBtn><GhostBtn onClick={() => setForm(null)}>Cancel</GhostBtn></div>
            </div>
          )}
          {[...leaseDocs, ...propertyDocs].length === 0 ? <p style={{ fontSize: 12, color: C.textMuted }}>No shared documents yet. Upload the lease once and every tenant on it can open it.</p> : (
            <div style={{ display: "grid", gap: 6 }}>
              {[...leaseDocs, ...propertyDocs].map((d) => (
                <div key={d.id} data-shared-doc={d.title} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "8px 12px", background: C.raised, borderRadius: 8, flexWrap: "wrap" }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, color: C.text, overflowWrap: "anywhere" }}>{d.title}</div>
                    <div style={{ fontSize: 11, color: C.textMuted }}>{d.audience === "property" ? `Every household at ${property?.name || "the property"}` : `Everyone on this lease (${members.length})`}</div>
                  </div>
                  <div style={{ display: "flex", gap: 6 }}><GhostBtn small onClick={() => openDoc(d)}>Open</GhostBtn><GhostBtn small danger onClick={() => removeDoc(d)}>Remove</GhostBtn></div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {past.length > 0 && (
        <details style={card}>
          <summary style={{ fontSize: 13, fontWeight: 600, color: C.text, cursor: "pointer" }}>Earlier leases on this unit ({past.length})</summary>
          <div style={{ display: "grid", gap: 6, marginTop: 10 }}>
            {past.map((l) => (
              <div key={l.id} style={{ fontSize: 12, color: C.textSub }}>
                {fmtDate(l.start_date)} – {l.end_date ? fmtDate(l.end_date) : "open"} · {(l.lease_tenants || []).map((m) => m.tenants?.name).filter(Boolean).join(", ") || "no tenants"}
                {" · "}<span style={{ color: C.textMuted }}>{leaseStatus(l, false).label}</span>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
