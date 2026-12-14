// "Who to call right now" for tenants. 911 always comes first; the rest depends on the property.
import { emergencyNumbersFor, telHref } from "../lib/emergencyNumbers";
import { LIGHT as C } from "../lib/tokens";

const call = { flexShrink: 0, display: "inline-flex", alignItems: "center", minHeight: 44, padding: "0 12px", border: `1px solid ${C.borderStrong}`, borderRadius: 10, color: C.gold, fontWeight: 600, fontSize: 14, textDecoration: "none", whiteSpace: "nowrap" };

export default function EmergencyNumbers({ propertyId, open = false }) {
  const numbers = emergencyNumbersFor(propertyId);
  return (
    <details open={open} data-emergency-numbers style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 14, marginBottom: 18 }}>
      <summary style={{ padding: "14px 16px", fontSize: 14, fontWeight: 600, color: C.red, cursor: "pointer" }}>Emergency numbers</summary>
      <div style={{ padding: "0 16px 6px" }}>
        <Line title="Fire, gas smell, crime in progress, or anyone in danger" when="Get to safety first." phone="911" label="Call 911"/>
        {numbers.map((n) => <Line key={n.phone} title={n.title} when={n.when} cost={n.cost} phone={n.phone} label={n.phone} name={[n.name, n.hours].filter(Boolean).join(", ")}/>)}
        <p style={{ margin: "12px 0", fontSize: 13, color: C.textSub }}>Once you’re safe, send a maintenance request too, so management knows what happened.</p>
      </div>
    </details>
  );
}

function Line({ title, when, cost, phone, label, name }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "12px 0", borderTop: `1px solid ${C.border}` }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>{title}</div>
        {name && <div style={{ fontSize: 13, color: C.text }}>{name}</div>}
        <div style={{ fontSize: 13, color: C.textSub, marginTop: 2 }}>{when}</div>
        {cost && <div style={{ fontSize: 13, color: C.text, marginTop: 6 }}><strong style={{ fontWeight: 600 }}>Who pays:</strong> {cost}</div>}
      </div>
      <a href={telHref(phone)} aria-label={`Call ${name || "911"}, ${phone}`} style={call}>{label}</a>
    </div>
  );
}
