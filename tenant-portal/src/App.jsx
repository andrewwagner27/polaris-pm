import { BrowserRouter as Router, Routes, Route, Navigate, Link, useLocation } from "react-router-dom";
import { PropertyScopeProvider, usePropertyScope } from "./lib/propertyScope";
import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { runPreloads } from "./lib/preload";
import { whenTenantKnown } from "./useTenant";
import { fetchTenantLedger } from "./lib/tenantFinancials";
import AuthLinkError, { LinkErrorCatcher } from "./AuthLinkError";
import AreaBoundary from "./AreaBoundary";
import { createArea } from "./lib/area";

// Manager workspace
import ProtectedManagerRoute    from "./ProtectedManagerRoute";

// Landlord
import ProtectedLandlordRoute from "./ProtectedLandlordRoute";

// Tenant
import AuthCallback           from "./AuthCallback";
import ForgotPassword         from "./ForgotPassword";
import ResetPassword          from "./ResetPassword";
import AcceptManagerInvite    from "./AcceptManagerInvite";

// Everything else downloads only for the people who use it (see lib/area.js). To add a screen, export it from its area
// file and name it here.
const site = createArea(() => import("./areas/site"));
const setup = createArea(() => import("./areas/setup"));
const vendor = createArea(() => import("./areas/vendor"));
const tenant = createArea(() => import("./areas/tenant"));
const landlord = createArea(() => import("./areas/landlord"));
const manager = createArea(() => import("./areas/manager"));

const LandingPage = site.screen("LandingPage");
const TermsOfUse = site.screen("TermsOfUse");
const PrivacyPolicy = site.screen("PrivacyPolicy");
const TenantOnboarding = setup.screen("TenantOnboarding");
const VendorAccess = vendor.screen("VendorAccess");
const VendorTicket = vendor.screen("VendorTicket");
const TenantShell = tenant.screen("TenantShell");
const HomeDashboard = tenant.screen("HomeDashboard");
const RentPaymentScreen = tenant.screen("RentPaymentScreen");
const TenantMaintenanceList = tenant.screen("TenantMaintenanceList");
const TenantMaintenanceDetail = tenant.screen("TenantMaintenanceDetail");
const MaintenanceRequestForm = tenant.screen("MaintenanceRequestForm");
const MessagingScreen = tenant.screen("MessagingScreen");
const BulletinBoard = tenant.screen("BulletinBoard");
const AccountScreen = tenant.screen("AccountScreen");
const ActivityLedger = tenant.screen("ActivityLedger");
const Wallet = tenant.screen("Wallet");
const DocumentsScreen = tenant.screen("DocumentsScreen");
const MoveInInspection = tenant.screen("MoveInInspection");
const LandlordShell = landlord.screen("LandlordShell");
const LandlordDashboard = landlord.screen("LandlordDashboard");
const LandlordTenants = landlord.screen("LandlordTenants");
const LandlordTenantDetail = landlord.screen("LandlordTenantDetail");
const LandlordProperties = landlord.screen("LandlordProperties");
const LandlordMaintenance = landlord.screen("LandlordMaintenance");
const LandlordFinancials = landlord.screen("LandlordFinancials");
const LandlordMessages = landlord.screen("LandlordMessages");
const LandlordReports = landlord.screen("LandlordReports");
const LandlordSettings = landlord.screen("LandlordSettings");
const LandlordApplications = landlord.screen("LandlordApplications");
const LandlordLeasing = landlord.screen("LandlordLeasing");
const LandlordBills = landlord.screen("LandlordBills");
const LandlordAgentCenter = landlord.screen("LandlordAgentCenter");
const EvictionWatch = landlord.screen("EvictionWatch");
const LandlordInspection = landlord.screen("LandlordInspection");
const FinancialSnapshot = landlord.screen("FinancialSnapshot");
const BudgetVsActual = landlord.screen("BudgetVsActual");
const ManagerLayout = manager.screen("ManagerLayout");
const ManagerDashboard = manager.screen("ManagerDashboard");
const ManagerMaintenance = manager.screen("ManagerMaintenance");
const ManagerInbox = manager.screen("ManagerInbox");
const ManagerPortfolio = manager.screen("ManagerPortfolio");
const ManagerRentView = manager.screen("ManagerRentView");
const ManagerTasksApprovals = manager.screen("ManagerTasksApprovals");
const ManagerLeasing = manager.screen("ManagerLeasing");

// Start on the part this address needs right away, instead of after the sign-in check.
const path = window.location.pathname;
const first = path === "/" || /^\/(landlord\/|manager\/)?login$/.test(path) || /^\/(about|faq|contact|terms|privacy)$/.test(path) ? site
  : path.startsWith("/onboarding") ? setup
  : path.startsWith("/vendor") ? vendor
  : path.startsWith("/landlord") ? landlord
  : path.startsWith("/manager") ? manager
  : /^\/(home|pay|maintenance|messages|bulletin|account|activity|wallet|documents|inspection)\b/.test(path) ? tenant : null;
first?.prefetch();

// Fetch the main screens' data in the background (see lib/preload.js). The balance is asked for first: it is the slowest
// and doesn't need the tenant's profile, so it is usually there by the time Home has something to show.
function TenantPreload() {
  useEffect(() => {
    let active = true, stop = () => {};
    fetchTenantLedger(supabase);
    whenTenantKnown().then((tenantId) => {
      if (active && tenantId) stop = runPreloads("tenant", { tenantId }, { delay: 0, together: true }).stop;
    }).catch(() => {});
    return () => { active = false; stop(); };
  }, []);
  return null;
}
function LandlordPreload() {
  const { selectedPropertyId, loading } = usePropertyScope();
  useEffect(() => {
    if (loading) return undefined;
    const p = runPreloads("landlord", { propertyId: selectedPropertyId }, { delay: 200, lanes: 5 });
    return p.stop;
  }, [selectedPropertyId, loading]);
  return null;
}

// Open before setup is finished: a tenant can always report a repair or reach management (F-13). Paying, and everything
// else, still needs the finished setup with its linked bank.
const DURING_SETUP = /^\/(maintenance|messages)(\/|$)/;
function SetupNotice({ to }) {
  return (
    <div role="status" style={{ display:"flex", flexWrap:"wrap", alignItems:"center", justifyContent:"space-between", gap:10, padding:"10px 16px", background:"#FBF6EC", borderBottom:"1px solid #C9A96E", color:"#18181B", fontSize:14, fontFamily:"var(--m-font)" }}>
      <span>Your account setup isn't finished. You can pay rent online once it is.</span>
      <Link to={to} style={{ display:"inline-flex", alignItems:"center", minHeight:44, padding:"0 16px", borderRadius:8, border:"1px solid #7A5C12", color:"#62480E", background:"#fff", fontWeight:600, textDecoration:"none" }}>Finish setup</Link>
    </div>
  );
}

// One guard around every tenant screen (a layout route), so moving between screens never re-checks and blanks the page.
function ProtectedTenantRoute() {
  const [status, setStatus] = useState("loading");
  const [setupUrl, setSetupUrl] = useState("");
  const { pathname } = useLocation();

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) { setStatus("unauth"); return; }
      const meta = session.user?.user_metadata || {};
      if (meta.role === "landlord") { setStatus("landlord"); return; }
      // An invited tenant finishes setup (including the bank account) before using the portal.
      if (meta.invited && !meta.onboarding_complete) {
        const id = meta.tenant_setup?.tenantId || meta.tenant_id;
        setSetupUrl(id ? "/onboarding?tenant_id=" + encodeURIComponent(id) : "/onboarding");
        setStatus("setup"); return;
      }
      setStatus("ok");
    });
  }, []);

  // Show the portal's background colour immediately — avoids a black flash before the auth check resolves.
  if (status === "loading") return <div style={{ minHeight:"100vh", background:"#F5F3EE" }}/>;
  if (status === "unauth")  return <Navigate to="/login" replace/>;
  if (status === "landlord") return <Navigate to="/landlord" replace/>;
  if (status === "setup" && DURING_SETUP.test(pathname)) return <TenantShell notice={<SetupNotice to={setupUrl}/>}/>;
  if (status === "setup")   return <Navigate to={setupUrl} replace/>;
  return <><TenantPreload/><TenantShell/></>;
}

export default function App() {
  return (
    <Router>
      <LinkErrorCatcher/>
      <AreaBoundary>
      <Routes>
        {/* Public */}
        <Route path="/"                element={<LandingPage/>}/>
        <Route path="/about"           element={<LandingPage page="about"/>}/>
        <Route path="/faq"             element={<LandingPage page="faq"/>}/>
        <Route path="/contact"         element={<LandingPage page="contact"/>}/>
        {/* Signing in happens in the home page's header. These addresses open it, so old links and bookmarks work. */}
        <Route path="/login"           element={<LandingPage key="login" signIn/>}/>
        <Route path="/forgot-password" element={<ForgotPassword/>}/>
        <Route path="/reset-password"  element={<ResetPassword/>}/>
        <Route path="/link-error"      element={<AuthLinkError/>}/>
        <Route path="/auth/callback"   element={<AuthCallback/>}/>
        <Route path="/onboarding"      element={<TenantOnboarding/>}/>
        <Route path="/vendor/:token"   element={<VendorAccess/>}/>
        <Route path="/vendor/ticket/:token" element={<VendorTicket/>}/>
        <Route path="/terms"           element={<TermsOfUse/>}/>
        <Route path="/privacy"         element={<PrivacyPolicy/>}/>
        <Route path="/accept-invite"   element={<AcceptManagerInvite/>}/>

        {/* Tenant */}
        <Route element={<ProtectedTenantRoute/>}>
        <Route path="/home"              element={<HomeDashboard/>}/>
        <Route path="/pay"               element={<RentPaymentScreen/>}/>
        <Route path="/maintenance"       element={<TenantMaintenanceList/>}/>
        <Route path="/maintenance/new"    element={<MaintenanceRequestForm/>}/>
        <Route path="/maintenance/:id"   element={<TenantMaintenanceDetail/>}/>
        <Route path="/messages"          element={<MessagingScreen/>}/>
        <Route path="/bulletin"          element={<BulletinBoard/>}/>
        <Route path="/account"           element={<AccountScreen/>}/>
        <Route path="/activity"          element={<ActivityLedger/>}/>
        <Route path="/wallet"            element={<Wallet/>}/>
        <Route path="/documents"         element={<DocumentsScreen/>}/>
        <Route path="/inspection"        element={<MoveInInspection/>}/>
        </Route>

        {/* Landlord */}
        <Route path="/landlord/login"           element={<LandingPage key="login" signIn/>}/>
        {/* Auth guard wraps the scope provider so the scope never mounts unauthenticated. */}
        <Route element={<ProtectedLandlordRoute/>}>
          {/* One property scope for the whole management app (survives navigation between landlord pages). */}
          <Route element={<PropertyScopeProvider><LandlordPreload/><LandlordShell/></PropertyScopeProvider>}>
            <Route path="/landlord"                 element={<LandlordDashboard/>}/>
            <Route path="/landlord/properties"      element={<LandlordProperties/>}/>
            <Route path="/landlord/tenants"         element={<LandlordTenants/>}/>
            <Route path="/landlord/tenants/:id"     element={<LandlordTenantDetail/>}/>
            <Route path="/landlord/applications"    element={<LandlordApplications/>}/>
            <Route path="/landlord/leasing"         element={<LandlordLeasing/>}/>
            <Route path="/landlord/bills"           element={<LandlordBills/>}/>
            <Route path="/landlord/maintenance"     element={<LandlordMaintenance/>}/>
            <Route path="/landlord/maintenance/:id" element={<LandlordMaintenance/>}/>
            <Route path="/landlord/financials"              element={<LandlordFinancials/>}/>
            <Route path="/landlord/financials/:tenantId"   element={<LandlordFinancials/>}/>
            <Route path="/landlord/messages"        element={<LandlordMessages/>}/>
            <Route path="/landlord/reports"         element={<LandlordReports/>}/>
            <Route path="/landlord/snapshot"        element={<FinancialSnapshot/>}/>
            <Route path="/landlord/budgets"         element={<BudgetVsActual/>}/>
            <Route path="/landlord/agent"           element={<LandlordAgentCenter/>}/>
            <Route path="/landlord/settings"        element={<LandlordSettings/>}/>
            <Route path="/landlord/evictions"       element={<EvictionWatch/>}/>
            <Route path="/landlord/inspections"     element={<LandlordInspection/>}/>
          </Route>
        </Route>

        {/* Manager workspace */}
        <Route path="/manager/login" element={<LandingPage key="login" signIn/>}/>
        <Route element={<ProtectedManagerRoute/>}>
          <Route element={<ManagerLayout/>}>
            {/* Core 7-destination nav */}
            <Route path="/manager"                  element={<ManagerDashboard/>}/>
            <Route path="/manager/inbox"            element={<ManagerInbox/>}/>
            <Route path="/manager/maintenance"      element={<ManagerMaintenance/>}/>
            <Route path="/manager/maintenance/:id"  element={<ManagerMaintenance/>}/>
            <Route path="/manager/leasing"          element={<ManagerLeasing/>}/>
            <Route path="/manager/portfolio"        element={<ManagerPortfolio/>}/>
            <Route path="/manager/rent"             element={<ManagerRentView/>}/>
            <Route path="/manager/tasks"            element={<ManagerTasksApprovals/>}/>
            {/* Legacy redirects — preserve old deep links */}
            <Route path="/manager/messages"         element={<Navigate to="/manager/inbox" replace/>}/>
            <Route path="/manager/tenants"          element={<Navigate to="/manager/portfolio?tab=tenants" replace/>}/>
            <Route path="/manager/properties"       element={<Navigate to="/manager/portfolio" replace/>}/>
            <Route path="/manager/insurance"        element={<Navigate to="/manager/portfolio?tab=insurance" replace/>}/>
            <Route path="/manager/inspections"      element={<Navigate to="/manager/maintenance?tab=inspections" replace/>}/>
            <Route path="/manager/approvals"        element={<Navigate to="/manager/tasks?tab=approvals" replace/>}/>
          </Route>
        </Route>

        <Route path="*" element={<Navigate to="/" replace/>}/>
      </Routes>
      </AreaBoundary>
    </Router>
  );
}
