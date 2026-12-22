import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";

// "+ Quick Action" opens a form on another page: it navigates there with { open: name } and the page opens that form.
// The request is cleared at once, so Back or a refresh doesn't open the form again.
export function useOpenRequest(name, open) {
  const { state, pathname, search } = useLocation();
  const navigate = useNavigate();
  const asked = state?.open === name;
  useEffect(() => {
    if (!asked) return;
    open();
    navigate(pathname + search, { replace: true, state: null });
  }, [asked]);   // eslint-disable-line react-hooks/exhaustive-deps -- runs once per request
}
