import { useEffect, useRef } from "react";

const FOCUSABLE = "button:not([disabled]),a[href],input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])";

// Keyboard and screen-reader behaviour of a pop-up window: focus moves in, Tab stays inside, Escape closes it, and focus
// returns to where it was. Put the returned ref on the window itself and give it tabIndex={-1}.
export function useDialog(onClose) {
  const ref = useRef(null), close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    const box = ref.current, before = document.activeElement;
    box?.focus({ preventScroll: true });
    const onKey = (e) => {
      if (e.key === "Escape") { e.stopPropagation(); close.current?.(); return; }
      if (e.key !== "Tab" || !box) return;
      const items = [...box.querySelectorAll(FOCUSABLE)].filter((x) => x.offsetParent !== null);
      if (!items.length) { e.preventDefault(); return; }
      const first = items[0], last = items.at(-1), at = document.activeElement;
      if (e.shiftKey ? at === first || at === box || !box.contains(at) : at === last || !box.contains(at)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    };
    document.addEventListener("keydown", onKey, true);
    return () => { document.removeEventListener("keydown", onKey, true); if (before?.isConnected) before.focus?.({ preventScroll: true }); };
  }, []);
  return ref;
}
