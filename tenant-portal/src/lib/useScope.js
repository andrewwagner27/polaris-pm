import { useEffect, useState } from "react";
import { supabase } from "../supabase";
import { SCOPES } from "./accounting";
import { C } from "./landlordTheme.js";
import { ALL } from "./propertyScopeCore.js";

export const selectStyle = { padding: "7px 12px", border: `1px solid rgba(${C.veil},0.08)`, borderRadius: 6, fontSize: 12, background: C.raised, color: C.textSub, outline: "none", fontFamily: "var(--m-font)", colorScheme:C.scheme };

// Portfolio / ownership entity / set of books / property, the same four views on every financial report.
// `propertyId`: the property picked in the top bar, where the report starts. Key the report by it so it follows the picker.
export function useScope(propertyId = ALL) {
  const [scope, setScope]     = useState(propertyId === ALL ? "portfolio" : "property");
  const [scopeId, setScopeId] = useState(propertyId === ALL ? "" : propertyId);
  const [owners, setOwners]   = useState([]);
  const [books, setBooks]     = useState([]);
  const [properties, setProperties] = useState([]);

  useEffect(() => {
    (async () => {
      const [{ data: o }, { data: b }, { data: p }] = await Promise.all([
        supabase.from("ownership_entities").select("id, name, type").order("name"),
        supabase.from("accounting_entities").select("id, name, owner_entity_id").order("name"),
        supabase.from("properties").select("id, name, accounting_entity_id").order("name"),
      ]);
      setOwners(o || []); setBooks(b || []); setProperties(p || []);
    })();
  }, []);

  const options = scope === "owner" ? owners : scope === "books" ? books : scope === "property" ? properties : [];
  const ready = scope === "portfolio" || !!scopeId;
  const label = scope === "portfolio" ? "Portfolio (all books)"
    : `${SCOPES.find(s => s.value === scope).label}: ${options.find(o => o.id === scopeId)?.name || "—"}`;
  // One owner, one set of books and one property are all the same view.
  const single = owners.length <= 1 && books.length <= 1 && properties.length <= 1;
  return { scope, scopeId, single, setScope: (s) => { setScope(s); setScopeId(""); }, setScopeId, owners, books, properties, options, ready, label,
           rpcScope: { p_scope: scope, p_scope_id: scope === "portfolio" ? null : (scopeId || null) } };
}
