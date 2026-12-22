// One persistent shell (header, menu, styles) around all of a portal's routes.
//
// Every screen used to render its own copy of the layout, so each navigation destroyed and rebuilt the whole page: the
// split-second freeze between screens. Now the shell stays mounted and only the content changes. Screens still render
// <TenantLayout>/<LandlordLayout>, which pass their details up through this context.
import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";
import { createScrollMemory, pageScroller } from "../lib/pageScroll";
import { Outlet, useLocation, useNavigate, useNavigationType } from "react-router-dom";

const ShellContext = createContext(null);

const outlet = <Outlet/>;   // one element, so a badge or name change never re-renders the page itself

export function PortalShell({ Shell }) {
  const [details, setDetails] = useState({});
  const { pathname, key } = useLocation();
  const how = useNavigationType();
  const [memory] = useState(createScrollMemory);
  // The page no longer disappears between screens, so a new one has to be opened at its top. Back keeps the browser's position.
  useLayoutEffect(() => {
    if (how !== "POP") window.scrollTo(0, 0);
    memory.arrive(key, how === "POP", pageScroller());
  }, [pathname, how]);   // eslint-disable-line react-hooks/exhaustive-deps -- a filter change in the address isn't a new page
  useEffect(() => {
    const onScroll = (e) => { if (e.target === pageScroller()) memory.save(e.target.scrollTop); };
    const onTouch = () => memory.stop();
    // iPhones can leave the whole frame shifted up after the keyboard closes.
    const onBlur = () => setTimeout(() => {
      const el = pageScroller(), typing = document.activeElement?.matches?.("input,textarea,select");
      if (el && !typing && window.scrollY > 0 && document.documentElement.scrollHeight <= window.innerHeight + 1) window.scrollTo(0, 0);
    }, 60);
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    document.addEventListener("touchstart", onTouch, { passive: true });
    document.addEventListener("focusout", onBlur);
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      document.removeEventListener("touchstart", onTouch);
      document.removeEventListener("focusout", onBlur);
    };
  }, [memory]);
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
  return { shownPath: tapped ?? pathname, navigate: (to, options) => { setTapped(to); go(to, options); } };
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
