import { Component, Suspense } from "react";
import { reloadForNewVersion } from "./lib/area";

const isDownloadError = (error) => /dynamically imported module|importing a module script|module script failed|preload CSS|JavaScript MIME type/i.test(error?.message || "");
const page = { minHeight:"100vh", background:"#F5F3EE" };

// Around every route: a plain background while a part of the app downloads, and a way to retry if it can't.
// Only download failures are handled here; any other error behaves as before.
export default class AreaBoundary extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error) {
    if (isDownloadError(error)) reloadForNewVersion({ storage: window.sessionStorage, reload: () => window.location.reload() });
  }
  render() {
    const { error } = this.state;
    if (error && !isDownloadError(error)) throw error;
    if (error) return (
      <div role="alert" style={{ ...page, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", gap:16, padding:24, boxSizing:"border-box", textAlign:"center", color:"#18181B" }}>
        <p style={{ margin:0, fontSize:16 }}>This page didn’t load. Check your connection and try again.</p>
        <button type="button" onClick={() => window.location.reload()} style={{ minHeight:44, padding:"0 20px", borderRadius:12, border:"none", background:"#7A5C12", color:"#FFFFFF", font:"inherit", fontWeight:600, cursor:"pointer" }}>Try again</button>
      </div>
    );
    return <Suspense fallback={<div style={page}/>}>{this.props.children}</Suspense>;
  }
}
