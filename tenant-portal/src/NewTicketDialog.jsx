// Management opens a maintenance ticket for a tenant, from a conversation. The tenant sees it in their Maintenance tab;
// nothing is sent to them from here.
import { useEffect, useId, useRef, useState } from "react";
import { supabase } from "./supabase";
import { C } from "./lib/landlordTheme";
import { TICKET_CATEGORIES, TICKET_PRIORITIES } from "./lib/ticketDraft";

export default function NewTicketDialog({ people, unitId, unitNumber, draft, tenantId, onClose, onCreated }) {
  const [form, setForm] = useState({ ...draft, tenantId });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const id = useId(), titleRef = useRef(null), savingRef = useRef(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  useEffect(() => {
    const opener = document.activeElement;
    titleRef.current?.focus();
    if (titleRef.current) { titleRef.current.setSelectionRange(0, 0); titleRef.current.scrollLeft = 0; }   // a long title shows from its start
    const onKey = (e) => { if (e.key === "Escape" && !savingRef.current) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); if (opener?.isConnected) opener.focus(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function create(e) {
    e.preventDefault();
    if (savingRef.current) return;
    if (!form.title.trim()) { setError("Give the ticket a title."); return; }
    savingRef.current = true; setSaving(true); setError("");
    try {
      const { data, error: failed } = await supabase.from("maintenance_requests").insert({
        tenant_id: form.tenantId, unit_id: unitId, category: form.category || "other", title: form.title.trim(),
        description: form.description.trim() || null, priority: form.priority, status: "open",
      }).select("id").single();
      if (failed || !data) throw failed || new Error("not saved");
      onCreated(data.id);
    } catch {
      savingRef.current = false; setSaving(false);
      setError("The ticket wasn’t saved. Check your connection and try again.");
    }
  }

  return (
    <div className="nt" onClick={() => !saving && onClose()}>
      <style>{`
        .nt{position:fixed;inset:0;z-index:200;display:flex;align-items:center;justify-content:center;padding:12px;background:rgba(0,0,0,.4);}
        .nt form{width:min(500px,100%);max-height:90vh;overflow-y:auto;background:${C.surface};color:${C.text};border-radius:14px;box-shadow:${C.overlay};padding:22px 24px;font-family:var(--m-font);}
        .nt h2{margin:0;font-size:17px;font-weight:600;} .nt p{margin:4px 0 16px;font-size:13px;color:${C.textMuted};line-height:1.5;}
        .nt label{display:block;margin-bottom:14px;font-size:12.5px;font-weight:500;color:${C.textSub};}
        .nt :is(input,select,textarea){display:block;width:100%;box-sizing:border-box;margin-top:5px;min-height:40px;padding:9px 12px;border:1px solid ${C.border};border-radius:9px;background:${C.surface};color:${C.text};font:inherit;font-size:14px;font-weight:400;color-scheme:${C.scheme};}
        .nt textarea{min-height:96px;resize:vertical;line-height:1.5;} .nt :is(input,select,textarea,button):focus-visible{outline:2px solid ${C.focus};outline-offset:1px;}
        .nt-two{display:grid;grid-template-columns:1fr 1fr;gap:0 14px;} .nt-foot{display:flex;justify-content:flex-end;gap:8px;margin-top:4px;}
        .nt-foot button{min-height:40px;padding:0 16px;border-radius:9px;border:1px solid ${C.borderStrong};background:transparent;color:${C.text};font:inherit;font-size:13.5px;font-weight:500;cursor:pointer;}
        .nt-foot button[type=submit]{background:${C.primary};border-color:${C.primary};color:${C.onPrimary};} .nt-foot button:disabled{opacity:.6;cursor:default;}
        .nt-err{margin-bottom:14px;padding:10px 12px;border-radius:9px;background:${C.redSoft};color:${C.red};font-size:13px;}
        @media(max-width:1024px){.nt :is(input,select,.nt-foot button){min-height:44px;} .nt :is(input,select,textarea){font-size:16px;}}
        @media(min-width:2000px){.nt form{zoom:1.2;max-height:75vh;}} @media(min-width:2400px){.nt form{zoom:1.4;max-height:64vh;}} @media(min-width:2800px){.nt form{zoom:1.6;max-height:56vh;}}
      `}</style>
      <form role="dialog" aria-modal="true" aria-labelledby={id} onClick={(e) => e.stopPropagation()} onSubmit={create} noValidate>
        <h2 id={id}>Create a ticket for Unit {unitNumber}</h2>
        <p>It goes to Maintenance, and the tenant can see it in their portal.</p>
        {error && <div role="alert" className="nt-err">{error}</div>}
        <label>Title<input ref={titleRef} value={form.title} onChange={set("title")} maxLength={120} placeholder="What needs fixing?"/></label>
        <label>Details<textarea value={form.description} onChange={set("description")} maxLength={4000}/></label>
        <div className="nt-two">
          <label>Category<select value={form.category} onChange={set("category")}>
            {!form.category && <option value="">Choose…</option>}
            {TICKET_CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select></label>
          <label>Priority<select value={form.priority} onChange={set("priority")}>{TICKET_PRIORITIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        </div>
        {people.length > 1 && <label>Reported by<select value={form.tenantId} onChange={set("tenantId")}>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
        <div className="nt-foot">
          <button type="button" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" disabled={saving}>{saving ? "Creating…" : "Create ticket"}</button>
        </div>
      </form>
    </div>
  );
}
