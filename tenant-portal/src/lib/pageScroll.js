// Where a portal page scrolls. On phones it is the content area inside a frame pinned to the screen: the browser's own
// page never scrolls, so Safari never shrinks and restores its toolbar and nothing can push the bottom bar around.
// On larger screens the page itself scrolls.
export const pageScroller = () => document.querySelector("[data-page-scroll]");

export function scrollPageTo(top) {
  window.scrollTo(0, top);
  const el = pageScroller();
  if (el) el.scrollTop = top;
}

// Remembers how far down each visited page was, for the Back button (the browser only does this for the page itself).
// The content may still be filling in, so a position that can't be reached yet is tried again for a moment, unless the
// person has started scrolling.
export function createScrollMemory({ frames = 30, next = (f) => requestAnimationFrame(f) } = {}) {
  const tops = new Map();
  let key = null, run = 0;
  return {
    save(top) { if (key !== null) tops.set(key, top); },
    stop() { run += 1; },
    arrive(newKey, isBack, el) {
      key = newKey; run += 1;
      const want = isBack ? tops.get(newKey) ?? 0 : 0, mine = run;
      if (!el) return;
      let left = frames;
      const attempt = () => {
        if (mine !== run) return;
        el.scrollTop = want;
        if (el.scrollTop < want - 1 && left-- > 0) next(attempt);
        else tops.set(newKey, el.scrollTop);
      };
      attempt();
    },
  };
}
