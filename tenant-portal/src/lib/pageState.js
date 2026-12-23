// Last-known page data, kept in memory for the signed-in session so returning to a screen paints it immediately
// while a fresh copy loads (same idea as useScopedLoad and tenantFinancialCache, for screens with plain useState).
//
// Memory only, never storage. sessionCaches.js clears it when the signed-in user changes or signs out; the epoch
// stops a request that started before that from writing one person's data back for the next.
import { useCallback, useState } from "react";

let store = new Map();
let epoch = 0;

export function clearPageState() { store = new Map(); epoch += 1; }
export function pageEpoch() { return epoch; }
export function peekPageState(key) { return store.get(key); }
export function writePageState(key, value, born = epoch) { if (born === epoch) store.set(key, value); }

// Fill a page's saved state ahead of its first visit: { "<key>.<name>": value }, then mark it loaded.
export function seedPage(key, values, born) {
  if (born !== epoch || store.has(`${key}:loaded`)) return;
  for (const [k, v] of Object.entries(values)) store.set(k, v);
  store.set(`${key}:loaded`, true);
}

// Load a page's data in the background and keep it for the first visit. load() → { name: value }, saved as "<key>.<name>".
export async function preloadPage(key, load) {
  if (store.has(`${key}:loaded`)) return;
  const born = epoch;
  const values = await load();
  if (values) seedPage(key, Object.fromEntries(Object.entries(values).map(([k, v]) => [`${key}.${k}`, v])), born);
}

// useState whose value survives leaving and re-opening the page.
export function usePageState(key, initial) {
  const [born] = useState(pageEpoch);
  const [value, setValue] = useState(() => (store.has(key) ? store.get(key) : initial));
  const set = useCallback((next) => setValue((prev) => {
    const v = typeof next === "function" ? next(prev) : next;
    writePageState(key, v, born);
    return v;
  }), [key, born]);
  return [value, set];
}

// The page's loading flag: true only until its first successful load this session. Later refreshes run behind the
// data already on screen.
export function usePageLoading(key) {
  const [born] = useState(pageEpoch);
  const seen = `${key}:loaded`;
  const [loading, setLoading] = useState(() => !store.has(seen));
  const set = useCallback((next) => {
    if (next) { if (!store.has(seen)) setLoading(true); return; }
    writePageState(seen, true, born);
    setLoading(false);
  }, [seen, born]);
  return [loading, set];
}
