// One dataset for the whole manager workspace, loaded once and shared by every page, so moving between the seven
// destinations is instant and the sidebar counts always match the pages. Rules live in managerWorkspace.js.
//
// SECURITY: every read runs as the signed-in user and Supabase RLS limits it to the manager's assigned properties.
// The property selector only filters what is shown; it never widens access.
/* eslint-disable react-refresh/only-export-components -- context module: provider + hook belong together */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { supabase, sessionUser } from "../supabase";
import { STAFF_TICKET_COLUMNS, withPrivateRows } from "./maintenanceColumns";
import { buildAgenda, buildQueue, buildSummary, buildThreads, buildWorkspace, isClosed, approvalTurn, DAY } from "./managerWorkspace";

const STORAGE_PREFIX = "modus.managerScope.v1:";
const STALE_MS = 30_000;
const Ctx = createContext(null);

const since = (days) => new Date(Date.now() - days * DAY).toISOString();
const SOURCES = {
  properties:  () => supabase.from("properties").select("id, name, address, city, state, zip, property_code, approval_threshold").order("name"),
  units:       () => supabase.from("units").select("id, property_id, unit_number, bedrooms, bathrooms, rent_amount").order("unit_number"),
  tenants:     () => supabase.from("tenants").select("id, user_id, unit_id, name, email, phone, status, archived, lease_start, lease_end, lease_end_action, rent_due_day, autopay_enabled, insurance_url, insurance_expires, emergency_contact_name, emergency_contact_phone, lease_document_url").order("name"),
  // Vendor phone/e-mail and links are server-only columns, so the shared safe column list is used.
  tickets:     () => supabase.from("maintenance_requests").select(STAFF_TICKET_COLUMNS).order("created_at", { ascending: false }).limit(500).then(withPrivateRows),
  messages:    () => supabase.from("messages").select("id, sender_id, recipient_id, tenant_id, body, created_at, agent_name, source").gte("created_at", since(180)).order("created_at", { ascending: false }).limit(1000),
  payments:    () => supabase.from("payments").select("id, tenant_id, unit_id, amount, amount_cents, status, category, due_date, paid_at, created_at, failure_reason, voided_at").gte("created_at", since(120)).order("created_at", { ascending: false }).limit(1000),
  inspections: () => supabase.from("inspections").select("id, tenant_id, inspection_date, status, tenant_signed_at, move_out_date, created_at").order("inspection_date", { ascending: false }).limit(200),
  // Staff-only notes (row rules: the owner, the author, and managers of the property). Tenants can't read this table.
  staffNotes:  () => supabase.from("manager_notes").select("id, body, created_at, maintenance_request_id").not("maintenance_request_id", "is", null).order("created_at", { ascending: false }).limit(500),
  approvals:   () => supabase.from("manager_approval_requests").select("id, property_id, title, kind, status, created_at, updated_at, due_date, amount_cents, description, recommendation, resolution_note, resolved_at, manager_response, manager_responded_at, maintenance_request_id, tenant_id").order("created_at", { ascending: false }).limit(300),
  prospects:   () => supabase.from("leasing_pipeline").select("id, prospect_name, email, phone, unit_id, stage, showing_at, applied_at, approved_at, notes, needs_review, created_at, updated_at").order("created_at", { ascending: false }).limit(500),
};
export const SOURCE_LABEL = { properties: "properties", units: "units", tenants: "tenants", tickets: "maintenance", messages: "messages", payments: "payments", inspections: "inspections", staffNotes: "internal notes", approvals: "owner approvals", prospects: "the leasing pipeline" };

const readScope = (uid) => { try { const v = JSON.parse(localStorage.getItem(STORAGE_PREFIX + uid)); return Array.isArray(v) ? v : []; } catch { return []; } };
const writeScope = (uid, ids) => { try { localStorage.setItem(STORAGE_PREFIX + uid, JSON.stringify(ids)); } catch { /* private mode: the choice just isn't remembered */ } };

export function ManagerDataProvider({ children }) {
  const { pathname } = useLocation();
  const [user, setUser] = useState(null);         // { id, name, isOwner }
  const [raw, setRaw] = useState(null);           // null until the first load finishes
  const [errors, setErrors] = useState({});       // { source: message } — a failed source is reported, never shown as empty
  const [requested, setRequested] = useState([]);
  const [now, setNow] = useState(() => new Date());
  const loadedAt = useRef(0);

  // Reload everything, or only the named sources. A source that fails keeps the rows already on screen.
  const reload = useCallback(async (...only) => {
    const names = only.length ? only : Object.keys(SOURCES);
    if (!only.length) loadedAt.current = Date.now();
    const results = await Promise.all(names.map(async (n) => { try { return await SOURCES[n](); } catch (e) { return { error: e }; } }));
    setRaw((prev) => ({ ...prev, ...Object.fromEntries(names.map((n, i) => [n, results[i].error ? prev?.[n] || [] : results[i].data || []])) }));
    setErrors((prev) => { const next = { ...prev }; names.forEach((n, i) => { if (results[i].error) next[n] = results[i].error.message || "Could not load"; else delete next[n]; }); return next; });
    setNow(new Date());
  }, []);

  useEffect(() => {
    let live = true;
    (async () => {
      const { user: u } = await sessionUser();
      if (!live || !u) return;
      const meta = u.user_metadata || {};
      setRequested(readScope(u.id));
      const { data } = await supabase.from("profiles").select("role").eq("id", u.id).maybeSingle();
      if (live) setUser({ id: u.id, name: [meta.first_name, meta.last_name].filter(Boolean).join(" ") || meta.full_name || u.email?.split("@")[0] || "Manager", firstName: meta.first_name || "", isOwner: data?.role === "landlord" });
    })();
    return () => { live = false; };
  }, []);

  // Fresh on arrival, when moving between pages and when the window regains focus (at most every 30 seconds).
  useEffect(() => { if (Date.now() - loadedAt.current > STALE_MS) void reload(); }, [pathname, reload]);
  useEffect(() => {
    const onFocus = () => { if (Date.now() - loadedAt.current > STALE_MS) void reload(); };
    window.addEventListener("focus", onFocus);
    const channel = supabase.channel("manager-workspace")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, () => reload("messages"))
      .subscribe();
    return () => { window.removeEventListener("focus", onFocus); supabase.removeChannel(channel); };
  }, [reload]);

  const value = useMemo(() => {
    const options = raw?.properties || [];
    const valid = requested.filter((id) => options.some((p) => p.id === id));   // an unassigned or deleted id is dropped
    const scope = valid.length === options.length ? [] : valid;
    const ws = raw ? buildWorkspace(raw, scope) : null;
    const threads = ws ? buildThreads(ws) : [];
    return {
      user, raw, ws, errors, now, reload, options, scope, loading: !raw, threads,
      setScope: (ids) => { setRequested(ids); if (user) writeScope(user.id, ids); },
      scopeName: scope.length === 0 ? (options.length === 1 ? options[0].name : "All properties") : scope.length === 1 ? options.find((p) => p.id === scope[0])?.name : `${scope.length} properties`,
      queue: ws ? buildQueue(ws, { now, errors }) : [],
      agenda: ws ? buildAgenda(ws, { now }) : [],
      summary: ws ? buildSummary(ws, { now }) : null,
      badges: ws ? {
        inbox: threads.filter((t) => t.state === "needs_reply").length,
        maintenance: ws.tickets.filter((t) => !isClosed(t)).length,
        tasks: ws.approvals.filter((a) => approvalTurn(a) === "manager").length,
      } : {},
    };
  }, [raw, requested, user, errors, now, reload]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useManagerData() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useManagerData needs <ManagerDataProvider>");
  return v;
}
