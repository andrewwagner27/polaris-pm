import { useSearchParams } from 'react-router-dom';
import { useState, useEffect } from "react";
import { supabase } from "./supabase";
import { usePageState, peekPageState, writePageState, pageEpoch } from "./lib/pageState";
import { registerPreload } from "./lib/preload";
import TenantLayout from "./TenantLayout";
import { useTenant } from "./useTenant";
import { getSignedStorageUrl } from "./storageUtils";

const C = {
  bg:       "#F5F3EE",
  surface:  "#FFFFFF",
  raised:   "#F8F7F4",
  border:   "#EAE6DE",
  text:     "#18181B",
  textSub:  "#52525B",
  textMuted:"#6B6B73",
  gold:     "#7A5C12",
  goldBg:   "#FBF6EC",
  goldDim:  "#C9A96E",
  blue:     "#1D4ED8",
  green:    "#15803D",
  red:      "#B91C1C",
  amber:    "#92400E",
};

// shared_documents.category → filter pill
const GROUP = { lease: "lease", addendum: "lease", renewal: "lease", move_in: "move_in", notice: "notices", rules: "notices", other: "notices" };

const CATEGORIES = [
  { id: "all",      label: "All" },
  { id: "lease",    label: "Lease" },
  { id: "payments", label: "Receipts" },
  { id: "move_in",  label: "Move-in" },
  { id: "notices",  label: "Notices" },
];

const loadShared = () => supabase.from("shared_documents").select("id, audience, title, category, storage_path, created_at").order("created_at", { ascending: false });
registerPreload("tenant", async () => {
  if (peekPageState("t.documents")) return;
  const born = pageEpoch();
  const { data, error } = await loadShared();
  if (!error && !peekPageState("t.documents")) writePageState("t.documents", { state: "ready", rows: data || [] }, born);
});

export default function DocumentsScreen() {
  const { tenant, loading } = useTenant();
  const [params, setParams] = useSearchParams();
  const filter = CATEGORIES.find(item => item.id === params.get("view"))?.id || "all";
  const [search, setSearch] = useState("");
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");

  // Shared documents (STAGED_20261208): the household's lease documents, property-wide documents and any
  // personal document, each stored once. Before that migration the table doesn't exist: only the personal lease.
  const [shared, setShared] = usePageState("t.documents", { state: "loading", rows: [] });
  useEffect(() => {
    if (!tenant?.id) return;
    let live = true;
    loadShared()
      .then(({ data, error: err }) => { if (live) setShared(err ? { state: "unavailable", rows: [] } : { state: "ready", rows: data || [] }); });
    return () => { live = false; };
  }, [tenant?.id]);

  const docs = [
    ...shared.rows.map(d => ({ id: d.id, title: d.title, group: GROUP[d.category] || "notices", path: d.storage_path,
      who: d.audience === "lease" ? "Shared with everyone on your lease" : d.audience === "property" ? "For everyone at your property" : "Only you" })),
    ...(tenant?.lease_document_url ? [{ id: "personal-lease", title: "Lease agreement", group: "lease", path: tenant.lease_document_url, who: "Only you" }] : []),
  ];
  const q = search.trim().toLowerCase();
  const visible = docs.filter(d => (filter === "all" || d.group === filter) && (!q || d.title.toLowerCase().includes(q)));
  const hasLease = docs.length > 0;

  async function openDoc(doc, download = false) {
    setOpening(doc.id + (download ? ":dl" : "")); setError("");
    try {
      const signed = await getSignedStorageUrl("lease-documents", doc.path, undefined, download ? { download: true } : {});
      if (!signed) throw new Error("Document unavailable");
      window.location.assign(signed);
    } catch {
      setError("We couldn’t open that document. Try again or contact your property manager for a copy.");
    } finally { setOpening(false); }
  }

  return (
    <TenantLayout tenantName={tenant?.name}>
      <style>{`
        
        *,*::before,*::after{box-sizing:border-box;margin:0;padding:0;}
        body{background:${C.bg};}
        .t-doc:hover{border-color:#353A44!important;}
        ::-webkit-scrollbar{width:4px;} ::-webkit-scrollbar-thumb{background:${C.border};border-radius:2px;}
        ::-webkit-scrollbar:horizontal{height:0;}
      `}</style>

      <div style={{ background: C.bg, minHeight: "100vh", color: C.text, fontFamily: "var(--m-font)", paddingBottom: 48 }}>

        {/* Header */}
        <div style={{ background: C.surface, borderBottom: `1px solid ${C.border}`, padding: "20px 20px 16px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
            <div style={{ fontFamily: "var(--m-font)", fontSize:"var(--m-fs-title)", fontWeight: 600, color: C.text }}>Documents</div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, background: C.raised, border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 12px" }}>
            <span style={{ color: C.textMuted, fontSize: 13 }}>⌕</span>
            <input aria-label="Search documents" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search documents…"
              style={{ flex: 1, background: "none", border: "none", outline: "none", color: C.text, fontSize: 13, fontFamily: "var(--m-font)" }} />
            {search && <button onClick={() => setSearch("")} style={{ background: "none", border: "none", color: C.textMuted, cursor: "pointer", fontSize: 13 }}>✕</button>}
          </div>
        </div>

        {/* Filter pills */}
        <div style={{ display: "flex", gap: 8, padding: "14px 20px", overflowX: "auto", scrollbarWidth: "none", borderBottom: `1px solid ${C.border}` }}>
          {CATEGORIES.map(cat => (
            <button key={cat.id} aria-pressed={filter === cat.id} onClick={() => { setError(""); setParams({ view: cat.id }); }} style={{ minHeight: 44, padding: "6px 16px", borderRadius: 22, fontSize: 13, fontWeight: 500, background: filter === cat.id ? C.goldDim : "transparent", color: filter === cat.id ? C.text : C.textSub, border: `1px solid ${filter === cat.id ? C.goldDim : C.border}`, cursor: "pointer", whiteSpace: "nowrap", fontFamily: "var(--m-font)", flexShrink: 0, transition: "all 0.12s" }}>
              {cat.label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div style={{ padding: "16px 20px 0" }}>
          {loading ? (
            <div style={{ textAlign: "center", padding: "60px 0", color: C.textMuted, fontSize: 13 }}>Loading…</div>
          ) : !tenant ? (
            // The account couldn't be loaded: never claim there are no documents.
            <div role="alert" style={{ textAlign:"center", padding:"60px 20px" }}>
              <h2 style={{ fontSize:16, marginBottom:8 }}>Documents unavailable right now</h2>
              <p style={{ fontSize:13, color:C.textSub }}>Refresh the page to try again, or contact your property manager for a copy.</p>
            </div>
          ) : visible.length > 0 ? (
            <div style={{ display:"grid", gap:10 }}>
              {visible.map(doc => (
                <div key={doc.id} data-doc={doc.title} style={{ background:C.surface, border:"1px solid " + C.border, borderRadius:12, padding:18 }}>
                  <h2 style={{ fontSize:16, overflowWrap:"anywhere" }}>{doc.title}</h2>
                  <p style={{ fontSize:12, color:C.textSub, marginTop:4 }}>{doc.who}</p>
                  <div style={{ display:"flex", gap:8, marginTop:10, flexWrap:"wrap" }}>
                    <button type="button" onClick={() => openDoc(doc)} disabled={!!opening} style={{ minHeight:44, padding:"0 12px" }}>
                      {opening === doc.id ? "Opening…" : "Open"}
                    </button>
                    <button type="button" onClick={() => openDoc(doc, true)} disabled={!!opening} style={{ minHeight:44, padding:"0 12px" }}>
                      {opening === doc.id + ":dl" ? "Preparing…" : "Download"}
                    </button>
                  </div>
                </div>
              ))}
              {error && <p role="alert" style={{ color:C.red }}>{error}</p>}
            </div>
          ) : shared.state === "loading" && !tenant?.lease_document_url ? (
            <div style={{ textAlign: "center", padding: "60px 0", color: C.textMuted, fontSize: 13 }}>Loading…</div>
          ) : (
            <div style={{ textAlign:"center", padding:"60px 20px" }}>
              <h2 style={{ fontSize:16, marginBottom:8 }}>{hasLease ? "No matching documents" : filter === "lease" ? "No lease available online" : "No documents yet"}</h2>
              {!hasLease && <p style={{ fontSize:13, color:C.textSub }}>Contact your property manager for a copy.</p>}
            </div>
          )}
        </div>

        {/* Coming soon notice */}
        <div style={{ margin: "20px 20px 0", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: "16px", display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ width: 8, height: 8, borderRadius: "50%", background: C.blue, flexShrink: 0 }} />
          <div>
            <div style={{ fontSize: 13, fontWeight: 500, color: C.text, marginBottom: 2 }}>Document uploads coming soon</div>
            <div style={{ fontSize: 12, color: C.textSub }}>You'll be able to upload renters insurance, IDs, and other files directly here.</div>
          </div>
        </div>

      </div>
    </TenantLayout>
  );
}