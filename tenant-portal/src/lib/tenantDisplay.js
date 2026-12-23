// How a tenant's name and unit read on screen. Display only: the stored values are never changed.

// "hannah brown" → "Hannah Brown", "O'NEIL" → "O'Neil". Words already in mixed case ("McDonald") are left alone.
// The "and" between two people stays lowercase: "amin and hannah" → "Amin and Hannah".
export function displayName(name) {
  return String(name || "").trim().split(/\s+/).map((word, i) => {
    if (i > 0 && /^and$/i.test(word)) return "and";
    const allUpper = word.length > 3 && word === word.toUpperCase();
    if (word !== word.toLowerCase() && !allUpper) return word;
    return word.toLowerCase().replace(/(^|[-'’])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase())
      .replace(/(['’])S$/u, "$1s");
  }).join(" ");
}

export const initialsOf = (name) => displayName(name).split(" ").filter((w) => w && w !== "and").map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "?";

// "12 Main St · Unit 2", with the street address added only when the property goes by another name.
export function unitLine(property, unit) {
  const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
  const name = property?.name || property?.address || "—";
  return [name, `Unit ${unit?.unit_number || "—"}`, property?.address && !same(property.address, name) && property.address].filter(Boolean).join(" · ");
}

// A stored date ("2027-01-01") as that same calendar day. new Date(value) reads it as the evening before in Ohio.
export const dateOnly = (value) => new Date(`${String(value).slice(0, 10)}T12:00:00`);
