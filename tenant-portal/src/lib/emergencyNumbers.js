// src/lib/emergencyNumbers.js
// Emergency numbers for each property, shown to its tenants (Maintenance, New request) and added by the server to the
// AI's emergency replies (api/_lib/emergencyContacts.js), so both always give the same numbers. Pure data, no I/O.
//
// Every number is checked on the organisation's own site on `verified_on`; re-check them about once a year.
// Keyed by property id because utilities, police and contractors differ by city.

const CLIFTON = "8421f3eb-49c1-426b-941b-0b1bfc0e752c";   // 12009 Clifton Blvd, Lakewood, OH

const NUMBERS = {
  [CLIFTON]: [
    // https://www.enbridgegas.com/ohio/safety/smell-gas
    { service: "gas_utility", name: "Enbridge Gas Ohio", phone: "1-877-542-2630", hours: "24/7", verified_on: "2026-12-14",
      title: "Gas smell", when: "Leave first. Call 911 and the gas company from outside." },
    // https://www.rotorooter.com/lakewoodoh/
    { service: "plumbing", name: "Roto-Rooter Lakewood", phone: "216-912-0251", hours: "24/7", verified_on: "2026-12-14",
      title: "Burst pipe, flooding or sewage", when: "For water you can’t stop. Shut off the water first if it’s safe. For a slow drip, send a request instead.",
      // Owner's rule (December 2026). Shown to tenants only; the AI never says who pays or who is at fault.
      cost: "Management pays when the building’s plumbing fails. You pay if you, your household or a guest caused the damage. We need photos to decide: once it’s safe, take them before anything is repaired, keep the receipt, and ask the plumber to write down the cause." },
    // https://lakewoodoh.gov/electricity-and-power-outages/
    { service: "power_outage", name: "The Illuminating Company", phone: "1-888-544-4877", hours: "", verified_on: "2026-12-14",
      title: "Power outage", when: "If the whole building or street is dark. For a downed wire, stay away and call 911." },
    // https://www.lakewoodoh.gov/directory
    { service: "police", name: "Lakewood Police, non-emergency", phone: "216-521-6773", hours: "", verified_on: "2026-12-14",
      title: "Police, not an emergency", when: "Noise, parking or something already over. If anyone is in danger, call 911." },
  ],
};

// Numbers for one property, or [] for a property we haven't verified any for.
export function emergencyNumbersFor(propertyId) {
  return NUMBERS[String(propertyId || "").toLowerCase()] || [];
}

export const telHref = (phone) => `tel:${String(phone).replace(/[^\d+]/g, "")}`;
