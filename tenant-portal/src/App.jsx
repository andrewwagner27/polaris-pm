import { BrowserRouter as Router, Routes, Route, Navigate, Outlet } from "react-router-dom";
import { PropertyScopeProvider, usePropertyScope } from "./lib/propertyScope";
import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { TenantShell } from "./TenantLayout";
import { LandlordShell } from "./LandlordLayout";
import { runPreloads } from "./lib/preload";
import { whenTenantKnown } from "./useTenant";
import { fetchTenantLedger } from "./lib/tenantFinancials";
import AuthLinkError, { LinkErrorCatcher } from "./AuthLinkError";

// Manager workspace
import ProtectedManagerRoute    from "./ProtectedManagerRoute";
import ManagerDashboard         from "./ManagerDashboard";
import ManagerMaintenance       from "./ManagerMaintenance";
import ManagerMessages          from "./ManagerMessages";
import ManagerInbox             from "./ManagerInbox";
import ManagerTenants           from "./ManagerTenants";
import ManagerApprovals         from "./ManagerApprovals";
import ManagerPortfolio         from "./ManagerPortfolio";
import ManagerRentView          from "./ManagerRentView";
import ManagerTasksApprovals    from "./ManagerTasksApprovals";
import { ManagerLeasing } from "./ManagerStubs";

// Landlord
import LandlordLogin          from "./LandlordLogin";
import LandlordDashboard      from "./LandlordDashboard";
import LandlordTenants        from "./LandlordTenants";
import LandlordTenantDetail   from "./LandlordTenantDetail";
import LandlordProperties     from "./LandlordProperties";
import LandlordMaintenance    from "./LandlordMaintenance";
import LandlordFinancials     from "./LandlordFinancials";
import LandlordMessages       from "./LandlordMessages";
import LandlordReports        from "./LandlordReports";
import LandlordSettings       from "./LandlordSettings";
import LandlordApplications   from "./LandlordApplications";
import LandlordLeasing         from "./LandlordLeasing";
import ProtectedLandlordRoute from "./ProtectedLandlordRoute";
import LandlordAgentCenter    from "./LandlordAgentCenter";
import EvictionWatch          from "./EvictionWatch";
import LandlordInspection    from "./LandlordInspection";
import FinancialSnapshot     from "./FinancialSnapshot";
import BudgetVsActual        from "./BudgetVsActual";

// Tenant
import LoginScreen            from "./LoginScreen";
import TenantOnboarding       from "./TenantOnboarding";
import HomeDashboard          from "./HomeDashboard";
import RentPaymentScreen      from "./RentPaymentScreen";
import TenantMaintenanceList  from "./TenantMaintenanceList";
import TenantMaintenanceDetail from "./TenantMaintenanceDetail";
import MaintenanceRequestForm from "./MaintenanceRequestForm";
import MessagingScreen        from "./MessagingScreen";
import BulletinBoard          from "./BulletinBoard";
import AccountScreen          from "./AccountScreen";
import ActivityLedger         from "./ActivityLedger";
import Wallet                  from "./Wallet";
import DocumentsScreen        from "./DocumentsScreen";
import MoveInInspection      from "./MoveInInspection";
import AuthCallback           from "./AuthCallback";
import LandingPage            from "./LandingPage";
import ForgotPassword         from "./ForgotPassword";
import ResetPassword          from "./ResetPassword";
import VendorAccess           from "./VendorAccess";
import VendorTicket           from "./VendorTicket";
import TermsOfUse             from "./TermsOfUse";
import PrivacyPolicy          from "./PrivacyPolicy";
import AcceptManagerInvite    from "./AcceptManagerInvite";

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
    const p = runPreloads("landlord", { propertyId: selectedPropertyId });
    return p.stop;
  }, [selectedPropertyId, loading]);
  return null;
}

// One guard around every tenant screen (a layout route), so moving between screens never re-checks and blanks the page.
function ProtectedTenantRoute() {
  const [status, setStatus] = useState("loading");
  const [setupUrl, setSetupUrl] = useState("");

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
  if (status === "setup")   return <Navigate to={setupUrl} replace/>;
  return <><TenantPreload/><TenantShell/></>;
}

export default function App() {
  return (
    <Router>
      <LinkErrorCatcher/>
      <Routes>
        {/* Public */}
        <Route path="/"                element={<LandingPage/>}/>
        <Route path="/about"           element={<LandingPage page="about"/>}/>
        <Route path="/faq"             element={<LandingPage page="faq"/>}/>
        <Route path="/contact"         element={<LandingPage page="contact"/>}/>
        <Route path="/login"           element={<LoginScreen/>}/>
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
        <Route path="/landlord/login"           element={<LandlordLogin/>}/>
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
        <Route path="/manager/login" element={<LandlordLogin managerMode/>}/>
        <Route element={<ProtectedManagerRoute/>}>
          <Route element={<PropertyScopeProvider><Outlet/></PropertyScopeProvider>}>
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
            <Route path="/manager/tenants"          element={<Navigate to="/manager/portfolio" replace/>}/>
            <Route path="/manager/properties"       element={<Navigate to="/manager/portfolio" replace/>}/>
            <Route path="/manager/insurance"        element={<Navigate to="/manager/portfolio" replace/>}/>
            <Route path="/manager/inspections"      element={<Navigate to="/manager/maintenance" replace/>}/>
            <Route path="/manager/approvals"        element={<Navigate to="/manager/tasks" replace/>}/>
          </Route>
        </Route>

        <Route path="*" element={<Navigate to="/" replace/>}/>
      </Routes>
    </Router>
  );
}
