// Splits the app by who uses it, so a phone downloads only its own part: a tenant never downloads the landlord screens.
//
// Each area (src/areas/*.js) is one file, fetched once. A screen waits for the file only the first time; after that it
// renders at once. (React.lazy per screen would blank the page on the first visit to every screen.)
import { createElement, use } from "react";

export function createArea(load) {
  let loaded = null, request = null;
  // A screen keeps a failed download (asking again on every render would never end); AreaBoundary handles it.
  const get = () => (request ??= load().then((m) => (loaded = m)));
  return {
    // Fetch ahead of time. If that fails, the screen makes its own try when it is opened.
    prefetch: () => get().catch(() => { request = null; }),
    screen: (name) => function AreaScreen(props) {
      return createElement((loaded ?? use(get()))[name], props);
    },
  };
}

// After a new version goes live, a page that was already open asks for a file that no longer exists. Load the new version
// once; if that doesn't help (no signal), AreaBoundary offers a button instead of reloading forever.
const KEY = "modus.reloadedAt";
export function reloadForNewVersion({ storage, reload, now = Date.now() }) {
  try {
    if (now - Number(storage.getItem(KEY) || 0) < 60_000) return false;
    storage.setItem(KEY, String(now));
  } catch { return false; }
  reload();
  return true;
}
