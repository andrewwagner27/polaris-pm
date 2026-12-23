import { useState, useEffect, useCallback } from "react";
import { supabase } from "./supabase";
import LandlordLayout from "./LandlordLayout";
import { usePageState, usePageLoading, preloadPage } from "./lib/pageState";
import { registerPreload } from "./lib/preload";
import { C } from "./lib/landlordTheme";

// ─── Stage definitions ────────────────────────────────────────────────────────

const STAGES = [
  { id: "vacancy",              label: "Vacancy",        color: C.textMuted },
  { id: "inquiry",              label: "Inquiry",        color: C.blue      },
  { id: "showing_scheduled",    label: "Showing Sched.", color: C.amber     },
  { id: "showing_completed",    label: "Showing Done",   color: C.scheme === "light" ? "#6D28D9" : "#A78BFA"   },
  { id: "application_received", label: "Application",    color: C.gold      },
  { id: "screening",            label: "Screening",      color: C.amber     },
  { id: "approved",             label: "Approved",       color: C.green     },
  { id: "lease_sent",           label: "Lease Sent",     color: C.action    },
  { id: "move_in",              label: "Move-In",        color: C.green     },
];

const STAGE_IDS = STAGES.map((s) => s.id);

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmtDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function initials(name) {
  return (name || "?")
    .split(" ")
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

// ─── Prospect card ────────────────────────────────────────────────────────────

function ProspectCard({ lead, onMove, onEdit }) {
  const stage = STAGES.find((s) => s.id === lead.stage);
  const dateLabel =
    lead.stage === "showing_scheduled" || lead.stage === "showing_completed"
      ? fmtDate(lead.showing_at)
      : lead.stage === "application_received" || lead.stage === "screening"
      ? fmtDate(lead.applied_at)
      : lead.stage === "approved"
      ? fmtDate(lead.approved_at)
      : fmtDate(lead.created_at);

  return (
    <div
      style={{
        background: C.surface,
        border: `1px solid ${C.border}`,
        borderRadius: 10,
        padding: "12px 14px",
        marginBottom: 8,
        cursor: "pointer",
        transition: "border-color 0.15s",
      }}
      onClick={() => onEdit(lead)}
      onMouseEnter={(e) => (e.currentTarget.style.borderColor = C.action)}
      onMouseLeave={(e) => (e.currentTarget.style.borderColor = C.border)}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
        <div
          style={{
            width: 30,
            height: 30,
            borderRadius: "50%",
            background: "rgba(201,169,104,0.14)",
            border: "1px solid rgba(201,169,104,0.25)",
            color: C.action,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 11,
            fontWeight: 600,
            flexShrink: 0,
          }}
        >
          {initials(lead.prospect_name)}
        </div>
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: C.text,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {lead.prospect_name}
          </div>
          {lead.unit && (
            <div style={{ fontSize: 11, color: C.textMuted, marginTop: 1 }}>
              {lead.unit.unit_number ? `Unit ${lead.unit.unit_number}` : "Unit"}
            </div>
          )}
        </div>
      </div>
      {dateLabel && (
        <div style={{ fontSize: 11, color: C.textMuted }}>{dateLabel}</div>
      )}
      {/* Stage advance buttons */}
      <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
        {lead.stage !== STAGE_IDS[0] && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const idx = STAGE_IDS.indexOf(lead.stage);
              onMove(lead.id, STAGE_IDS[idx - 1]);
            }}
            style={{
              flex: 1,
              minHeight: 28,
              borderRadius: 6,
              border: `1px solid ${C.border}`,
              background: "transparent",
              color: C.textSub,
              fontSize: 11,
              cursor: "pointer",
              fontFamily: "var(--m-font)",
            }}
          >
            ← Back
          </button>
        )}
        {lead.stage !== STAGE_IDS[STAGE_IDS.length - 1] && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const idx = STAGE_IDS.indexOf(lead.stage);
              onMove(lead.id, STAGE_IDS[idx + 1]);
            }}
            style={{
              flex: 1,
              minHeight: 28,
              borderRadius: 6,
              border: "none",
              background: "rgba(201,169,104,0.14)",
              color: C.action,
              fontSize: 11,
              fontWeight: 600,
              cursor: "pointer",
              fontFamily: "var(--m-font)",
            }}
          >
            Advance →
          </button>
        )}
      </div>
    </div>
  );
}

// ─── Stage column ─────────────────────────────────────────────────────────────

function StageColumn({ stage, leads, onMove, onEdit }) {
  return (
    <div
      style={{
        minWidth: 220,
        maxWidth: 240,
        flexShrink: 0,
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 7,
          marginBottom: 10,
          paddingBottom: 8,
          borderBottom: `2px solid ${stage.color}`,
        }}
      >
        <span style={{ fontSize: 12, fontWeight: 600, color: stage.color, letterSpacing: "0.06em" }}>
          {stage.label.toUpperCase()}
        </span>
        {leads.length > 0 && (
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              background: stage.color + "22",
              color: stage.color,
              padding: "1px 7px",
              borderRadius: 8,
            }}
          >
            {leads.length}
          </span>
        )}
      </div>
      <div style={{ flex: 1 }}>
        {leads.map((lead) => (
          <ProspectCard key={lead.id} lead={lead} onMove={onMove} onEdit={onEdit} />
        ))}
        {leads.length === 0 && (
          <div
            style={{
              fontSize: 12,
              color: C.textMuted,
              textAlign: "center",
              padding: "20px 0",
              border: `1px dashed ${C.border}`,
              borderRadius: 8,
            }}
          >
            No prospects
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Prospect detail / edit modal ─────────────────────────────────────────────

function ProspectModal({ lead, onClose, onSave, onDelete }) {
  const [form, setForm] = useState({
    prospect_name: lead?.prospect_name ?? "",
    email: lead?.email ?? "",
    phone: lead?.phone ?? "",
    stage: lead?.stage ?? "inquiry",
    notes: lead?.notes ?? "",
    showing_at: lead?.showing_at ? lead.showing_at.slice(0, 16) : "",
  });
  const [saving, setSaving] = useState(false);

  const field = (k) => (v) => setForm((f) => ({ ...f, [k]: typeof v === "string" ? v : v.target.value }));

  async function save() {
    setSaving(true);
    await onSave({ ...lead, ...form, showing_at: form.showing_at || null });
    setSaving(false);
  }

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.65)",
        zIndex: 500,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: C.surface,
          border: `1px solid ${C.border}`,
          borderRadius: 14,
          padding: 24,
          width: "100%",
          maxWidth: 480,
          maxHeight: "90vh",
          overflowY: "auto",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
          <div style={{ fontSize: 16, fontWeight: 600, color: C.text }}>
            {lead?.id ? "Edit Prospect" : "Add Prospect"}
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ background: "transparent", border: "none", color: C.textSub, fontSize: 18, cursor: "pointer" }}
          >
            ✕
          </button>
        </div>

        {[
          { label: "Name", key: "prospect_name", placeholder: "Full name" },
          { label: "Email", key: "email", placeholder: "email@example.com" },
          { label: "Phone", key: "phone", placeholder: "(555) 000-0000" },
        ].map(({ label, key, placeholder }) => (
          <div key={key} style={{ marginBottom: 14 }}>
            <label style={{ fontSize: 12, fontWeight: 600, color: C.textSub, display: "block", marginBottom: 4 }}>
              {label}
            </label>
            <input
              value={form[key]}
              onChange={field(key)}
              placeholder={placeholder}
              style={{
                width: "100%",
                padding: "9px 12px",
                fontSize: 13,
                border: `1px solid ${C.border}`,
                borderRadius: 7,
                background: C.raised,
                color: C.text,
                outline: "none",
                boxSizing: "border-box",
                fontFamily: "var(--m-font)",
              }}
            />
          </div>
        ))}

        <div style={{ marginBottom: 14 }}>
          <label style={{ fontSize: 12, fontWeight: 600, color: C.textSub, display: "block", marginBottom: 4 }}>
            Stage
          </label>
          <select
            value={form.stage}
            onChange={field("stage")}
            style={{
              width: "100%",
              padding: "9px 12px",
              fontSize: 13,
              border: `1px solid ${C.border}`,
              borderRadius: 7,
              background: C.raised,
              color: C.text,
              outline: "none",
              boxSizing: "border-box",
              fontFamily: "var(--m-font)",
            }}
          >
            {STAGES.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
        </div>

        <div style={{ marginBottom: 14 }}>
          <label style={{ fontSize: 12, fontWeight: 600, color: C.textSub, display: "block", marginBottom: 4 }}>
            Showing Date/Time
          </label>
          <input
            type="datetime-local"
            value={form.showing_at}
            onChange={field("showing_at")}
            style={{
              width: "100%",
              padding: "9px 12px",
              fontSize: 13,
              border: `1px solid ${C.border}`,
              borderRadius: 7,
              background: C.raised,
              color: C.text,
              outline: "none",
              boxSizing: "border-box",
              fontFamily: "var(--m-font)",
              colorScheme:C.scheme,
            }}
          />
        </div>

        <div style={{ marginBottom: 20 }}>
          <label style={{ fontSize: 12, fontWeight: 600, color: C.textSub, display: "block", marginBottom: 4 }}>
            Notes
          </label>
          <textarea
            value={form.notes}
            onChange={field("notes")}
            rows={3}
            placeholder="Any notes about this prospect…"
            style={{
              width: "100%",
              padding: "9px 12px",
              fontSize: 13,
              border: `1px solid ${C.border}`,
              borderRadius: 7,
              background: C.raised,
              color: C.text,
              outline: "none",
              boxSizing: "border-box",
              fontFamily: "var(--m-font)",
              resize: "vertical",
            }}
          />
        </div>

        <div style={{ display: "flex", gap: 10 }}>
          <button
            type="button"
            onClick={save}
            disabled={saving || !form.prospect_name.trim()}
            style={{
              flex: 1,
              minHeight: 40,
              borderRadius: 8,
              border: "none",
              background: C.action,
              color: C.onGold,
              fontSize: 13,
              fontWeight: 600,
              cursor: "pointer",
              fontFamily: "var(--m-font)",
              opacity: saving ? 0.6 : 1,
            }}
          >
            {saving ? "Saving…" : "Save"}
          </button>
          {lead?.id && (
            <button
              type="button"
              onClick={() => onDelete(lead.id)}
              style={{
                minHeight: 40,
                padding: "0 16px",
                borderRadius: 8,
                border: `1px solid rgba(240,112,112,0.3)`,
                background: "transparent",
                color: C.red,
                fontSize: 13,
                cursor: "pointer",
                fontFamily: "var(--m-font)",
              }}
            >
              Delete
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────

const readLeads = () => supabase
  .from("leasing_pipeline")
  .select("*, unit:units(id, unit_number)")   // units has no address column: asking for one failed the whole page
  .order("created_at", { ascending: false });
registerPreload("landlord", () => preloadPage("l.leasing", async () => {
  const { data, error } = await readLeads();
  return error ? null : { leads: data ?? [] };
}));

export default function LandlordLeasing() {
  const [leads, setLeads]       = usePageState("l.leasing.leads", []);
  const [loading, setLoading]   = usePageLoading("l.leasing");
  const [editing, setEditing]   = useState(null); // null | lead object | {}
  const [error, setError]       = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error: err } = await readLeads();
    if (err) setError(err.message);
    else setLeads(data ?? []);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function moveStage(id, newStage) {
    const extra =
      newStage === "approved" ? { approved_at: new Date().toISOString() } : {};
    const { error: err } = await supabase
      .from("leasing_pipeline")
      .update({ stage: newStage, ...extra })
      .eq("id", id);
    if (err) { setError(err.message); return; }
    setLeads((ls) =>
      ls.map((l) => (l.id === id ? { ...l, stage: newStage, ...extra } : l))
    );
  }

  async function saveLead(form) {
    const row = {
      prospect_name: form.prospect_name,
      email: form.email || null,
      phone: form.phone || null,
      stage: form.stage,
      notes: form.notes || null,
      showing_at: form.showing_at || null,
    };
    if (form.id) {
      const { error: err } = await supabase
        .from("leasing_pipeline")
        .update(row)
        .eq("id", form.id);
      if (err) { setError(err.message); return; }
    } else {
      // For manual inserts, resolve landlord_id from the authenticated user's profile.
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        const { data: landlord } = await supabase
          .from("landlords")
          .select("id")
          .eq("auth_user_id", user.id)
          .maybeSingle();
        if (landlord?.id) row.landlord_id = landlord.id;
      }
      const { error: err } = await supabase
        .from("leasing_pipeline")
        .insert(row);
      if (err) { setError(err.message); return; }
    }
    setEditing(null);
    load();
  }

  async function deleteLead(id) {
    const { error: err } = await supabase
      .from("leasing_pipeline")
      .delete()
      .eq("id", id);
    if (err) { setError(err.message); return; }
    setEditing(null);
    setLeads((ls) => ls.filter((l) => l.id !== id));
  }

  const byStage = (stageId) => leads.filter((l) => l.stage === stageId);

  return (
    <LandlordLayout>
      <div className="l-page" style={{ minHeight: "100%" }}>
        {/* Header */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24, flexWrap: "wrap", gap: 12 }}>
          <div>
            <h1 style={{ margin: 0, fontSize: "var(--m-fs-title)", fontWeight: 600, color: C.text }}>
              Leasing Pipeline
            </h1>
            <p style={{ margin: "4px 0 0", fontSize: 13, color: C.textMuted }}>
              Prospect tracking · Powered by ShowMojo
            </p>
          </div>
          <button
            type="button"
            onClick={() => setEditing({})}
            style={{
              minHeight: 40,
              padding: "0 18px",
              borderRadius: 8,
              border: "none",
              background: C.action,
              color: C.onGold,
              fontSize: 13,
              fontWeight: 600,
              cursor: "pointer",
              fontFamily: "var(--m-font)",
            }}
          >
            + Add Prospect
          </button>
        </div>

        {error && (
          <div style={{ marginBottom: 16, padding: "10px 14px", borderRadius: 8, background: "rgba(240,112,112,0.1)", border: "1px solid rgba(240,112,112,0.2)", color: C.red, fontSize: 13 }}>
            {error}
          </div>
        )}

        {loading ? (
          <div className="m-late" style={{ color: C.textMuted, fontSize: 14, padding: 32, textAlign: "center" }}>Loading…</div>
        ) : (
          /* Horizontal scroll board */
          <div
            style={{
              display: "flex",
              gap: 16,
              overflowX: "auto",
              paddingBottom: 16,
              alignItems: "flex-start",
            }}
          >
            {STAGES.map((stage) => (
              <StageColumn
                key={stage.id}
                stage={stage}
                leads={byStage(stage.id)}
                onMove={moveStage}
                onEdit={setEditing}
              />
            ))}
          </div>
        )}

        {leads.length === 0 && !loading && (
          <div
            style={{
              textAlign: "center",
              padding: "48px 24px",
              color: C.textMuted,
              fontSize: 14,
              border: `1px dashed ${C.border}`,
              borderRadius: 12,
              marginTop: 8,
            }}
          >
            <div style={{ fontSize: 32, marginBottom: 12 }}>🏠</div>
            <div style={{ fontWeight: 600, color: C.textSub, marginBottom: 6 }}>No prospects yet</div>
            <div>Prospects appear here automatically via ShowMojo webhooks, or add one manually.</div>
          </div>
        )}
      </div>

      {editing !== null && (
        <ProspectModal
          lead={editing?.id ? editing : null}
          onClose={() => setEditing(null)}
          onSave={saveLead}
          onDelete={deleteLead}
        />
      )}
    </LandlordLayout>
  );
}
