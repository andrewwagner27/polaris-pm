// One persistent shell (header, menu, styles) around all of a portal's routes.
//
// Every screen used to render its own copy of the layout, so each navigation destroyed and rebuilt the whole page: the
// split-second freeze between screens. Now the shell stays mounted and only the content changes. Screens still render
// <TenantLayout>/<LandlordLayout>, which pass their details up through this context.
import { createContext, useContext, useLayoutEffect, useState } from "react";
import { Outlet, useLocation, useNavigate, useNavigationType } from "react-router-dom";

const ShellContext = createContext(null);

const outlet = <Outlet/>;   // one element, so a badge or name change never re-renders the page itself

export function PortalShell({ Shell }) {
  const [details, setDetails] = useState({});
  const { pathname } = useLocation();
  const how = useNavigationType();
  // The page no longer disappears between screens, so a new one has to be opened at its top. Back keeps the browser's position.
  useLayoutEffect(() => { if (how !== "POP") window.scrollTo(0, 0); }, [pathname, how]);
  return <ShellContext.Provider value={setDetails}><Shell {...details}>{outlet}</Shell></ShellContext.Provider>;
}

// The menu responds to a tap at once, while the next screen renders in the background.
// → { shownPath: what the menu should highlight, navigate: use for menu items }
export function useMenuNavigation() {
  const { pathname, key } = useLocation();
  const go = useNavigate();
  const [tapped, setTapped] = useState(null);
  const [seenKey, setSeenKey] = useState(key);
  if (seenKey !== key) { setSeenKey(key); setTapped(null); }   // arrived: follow the address again
  return { shownPath: tapped ?? pathname, navigate: (to) => { setTapped(to); go(to); } };
}

// Hands the page's details to the shell. Returns false when there is no shell around the page (tests, previews).
export function usePortalPage(details) {
  const setDetails = useContext(ShellContext);
  useLayoutEffect(() => {
    if (!setDetails) return;
    setDetails((prev) => {
      // A screen that is still loading the name keeps the one already shown.
      const next = { ...details, ...(details.tenantName === undefined && prev.tenantName ? { tenantName: prev.tenantName } : {}) };
      return Object.keys({ ...prev, ...next }).every((k) => prev[k] === next[k]) ? prev : next;
    });
  });
  return !!setDetails;
}
