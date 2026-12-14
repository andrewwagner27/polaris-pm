/**
 * Documents tab of Portfolio: upload and open files for a property. Each document says who can see it; "Management
 * only" is the default, so nothing reaches tenants by accident. Database rules decide access, not this page.
 */
import { useCallback, useEffect, useState } from "react";
import { supabase } from "./supabase";
import { useManagerData } from "./lib/managerData";
import { fmtDay } from "./lib/managerWorkspace";
import { getSignedStorageUrl } from "./storageUtils";
import { Card, Empty, Row, Skeleton, Tag } from "./ui/manager";
import { GhostBtn, PrimaryBtn } from "./ui/Button";
import { DARK as C } from "./lib/tokens";

const BUCKET = "lease-documents";
const MAX_MB = 20;
const TYPES = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
const CATEGORY = { lease: "Lease", addendum: "Addendum", renewal: "Renewal", move_in: "Move-in", notice: "Notice", rules: "Building rules", insurance: "Insurance", other: "Other" };
const extensionOf = (name) => String(name || "").split(".").pop().toLowerCase();
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

export default function ManagerDocuments() {
  const { ws, user, options, scope } = useManagerData();
  const [docs, setDocs] = useState(null);       // null while loading, false if it failed
  const [leases, setLeases] = useState([]);     // the current lease per unit, for "one household"
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({});
  const [state, setState] = useState({});

  const fetchAll = useCallback(() => Promise.all([
      supabase.from("shared_documents").select("id, audience, property_id, lease_id, tenant_id, title, category, storage_path, uploaded_by, created_at").order("created_at", { ascending: false }),
      supabase.from("leases").select("id, unit_id, start_date, end_date"),
    ]), []);
  const show = ([d, l]) => { setDocs(d.error ? false : d.data || []); setLeases(l.data || []); };
  const load = async () => show(await fetchAll());
  useEffect(() => {
    let live = true;
    fetchAll().then((r) => { if (live) show(r); });
    return () => { live = false; };
  }, [fetchAll]);

  const unitOfLease = (id) => ws.unitById.get(leases.find((l) => l.id === id)?.unit_id);
  const namesIn = (unit) => ws.tenants.filter((t) => t.unit_id === unit.id).map((t) => t.name).join(" & ");
  // The lease that started most recently is the household living there now.
  const households = ws.units.map((unit) => ({ unit, names: namesIn(unit), lease: leases.filter((l) => l.unit_id === unit.id && l.start_date <= today()).sort((a, b) => b.start_date.localeCompare(a.start_date))[0] })).filter((h) => h.lease && h.names);
  const who = (d) => d.audience === "management" ? "Management only" : d.audience === "property" ? "Everyone at the property" : d.audience === "lease" ? `Household in Unit ${unitOfLease(d.lease_id)?.unit_number || "?"}` : ws.tenantById.get(d.tenant_id)?.name || "One tenant";
  const propertyOf = (d) => d.property_id || unitOfLease(d.lease_id)?.property_id || ws.tenantById.get(d.tenant_id)?.unit.property_id;
  const shown = (docs || []).filter((d) => ws.properties.some((p) => p.id === propertyOf(d)));

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  function pick(e) {
    const file = e.target.files?.[0] || null;
    setState({});
    setForm((f) => ({ ...f, file, title: f.title || (file ? file.name.replace(/\.[^.]+$/, "") : "") }));
  }
  function start() { setState({}); setForm({ audience: "management", category: "other", property: scope.length === 1 ? scope[0] : options.length === 1 ? options[0].id : "" }); setAdding(true); }

  async function upload(e) {
    e.preventDefault();
    const { file } = form, type = TYPES[extensionOf(file?.name)];
    if (!file || !type) { setState({ error: "Choose a PDF, Word, Excel, JPG or PNG file." }); return; }
    if (file.size > MAX_MB * 1024 * 1024) { setState({ error: `The file must be under ${MAX_MB} MB.` }); return; }
    const household = households.find((h) => h.lease.id === form.lease);
    if (form.audience === "lease" && !household) { setState({ error: "Choose a household." }); return; }
    const property = form.audience === "lease" ? household.unit.property_id : form.property;
    setState({ saving: true });
    const path = `shared/manager/${property}/${user.id}/${crypto.randomUUID()}.${extensionOf(file.name)}`;
    const up = await supabase.storage.from(BUCKET).upload(path, file, { contentType: type });
    if (up.error) { setState({ error: "The file wasn’t uploaded. Try again." }); return; }
    const row = await supabase.from("shared_documents").insert({ audience: form.audience, ...(form.audience === "lease" ? { lease_id: form.lease } : { property_id: property }),
      title: form.title.trim(), category: form.category, storage_path: path, uploaded_by: user.id });
    if (row.error) {
      await supabase.storage.from(BUCKET).remove([path]);   // no orphaned file
      setState({ error: "The document wasn’t saved. Try again." });
      return;
    }
    setAdding(false); setState({ ok: "Document uploaded" });
    await load();
  }
  async function open(d) {
    const url = await getSignedStorageUrl(BUCKET, d.storage_path);
    if (url) window.open(url, "_blank", "noopener"); else setState({ error: "Couldn’t open that document." });
  }
  async function remove(d) {
    if (!window.confirm(`Remove “${d.title}”? This can’t be undone.`)) return;
    const { data, error } = await supabase.from("shared_documents").delete().eq("id", d.id).select("id");
    if (error || !data?.length) { setState({ error: "The document wasn’t removed." }); return; }
    await supabase.storage.from(BUCKET).remove([d.storage_path]);
    setState({ ok: "Document removed" });
    await load();
  }

  if (docs === null) return <Skeleton/>;
  return (
    <>
      {state.error && !adding && <p className="mw-error" role="alert" style={{ marginBottom: 12 }}>{state.error}</p>}
      {state.ok && <p className="mw-ok" role="status" style={{ marginBottom: 12 }}>{state.ok}</p>}
      {adding ? (
        <Card title="Upload a document">
          <form className="mw-form" onSubmit={upload}>
            <label>File (PDF, Word, Excel, JPG or PNG, up to {MAX_MB} MB)<input type="file" required accept={Object.keys(TYPES).map((t) => `.${t}`).join(",")} onChange={pick}/></label>
            <div className="mw-two">
              <label>Title<input required maxLength={200} value={form.title || ""} onChange={set("title")}/></label>
              <label>Type<select value={form.category} onChange={set("category")}>{Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            </div>
            <div className="mw-two">
              <label>Who can see it
                <select value={form.audience} onChange={set("audience")}>
                  <option value="management">Management only</option><option value="lease">One household</option><option value="property">Every tenant at the property</option>
                </select>
              </label>
              {form.audience === "lease"
                ? <label>Household<select required value={form.lease || ""} onChange={set("lease")}><option value="">Choose a household</option>{households.map((h) => <option key={h.lease.id} value={h.lease.id}>{`Unit ${h.unit.unit_number}: ${h.names}`}</option>)}</select></label>
                : <label>Property<select required value={form.property} onChange={set("property")}><option value="">Choose a property</option>{options.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
            </div>
            {form.audience !== "management" && <p className="mw-note" style={{ margin: 0, color: C.amber }}>{form.audience === "property" ? "Every current tenant at this property will see this in their Documents." : "Everyone on this lease will see this in their Documents."}</p>}
            {state.error && <p className="mw-error" role="alert">{state.error}</p>}
            <div className="mw-actions"><PrimaryBtn type="submit" disabled={state.saving || !user}>{state.saving ? "Uploading…" : "Upload"}</PrimaryBtn><GhostBtn onClick={() => { setAdding(false); setState({}); }}>Cancel</GhostBtn></div>
          </form>
        </Card>
      ) : <div style={{ marginBottom: 16 }}><PrimaryBtn small onClick={start}>Upload a document</PrimaryBtn></div>}
      <Card label="Documents">
        {docs === false ? <Empty>Documents didn’t load. Refresh the page to try again.</Empty> : shown.length === 0 && <Empty>No documents yet.</Empty>}
        {shown.map((d) => (
          <Row key={d.id} title={d.title} sub={`${CATEGORY[d.category] || "Other"} · ${fmtDay(d.created_at, { month: "short", day: "numeric", year: "numeric" })}`}
            right={<span style={{ display: "flex", gap: 10, alignItems: "center", flexShrink: 0 }}>
              <Tag color={d.audience === "management" ? C.textSub : C.amber}>{who(d)}</Tag>
              <button type="button" className="mw-link" aria-label={`Open ${d.title}`} onClick={() => open(d)}>Open</button>
              {(d.uploaded_by === user?.id || user?.isOwner) && <button type="button" className="mw-link" aria-label={`Remove ${d.title}`} onClick={() => remove(d)}>Remove</button>}
            </span>}/>
        ))}
      </Card>
    </>
  );
}
