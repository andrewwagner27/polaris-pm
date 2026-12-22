// One sign-in for everyone. Where a person lands comes from their account's role on the server (profiles.role), never
// from what they pick. This only chooses the first page: the route guards and the database still check every request.
import { supabase } from "../supabase";
import { clearTenantCache } from "../useTenant";

export function homeFor(role, user) {
  if (role === "landlord") return "/landlord";
  if (role === "manager") return "/manager";
  // An invited tenant who hasn't finished setup goes back to it.
  const meta = user?.user_metadata || {};
  if ((meta.tenant_setup || meta.invited) && !meta.onboarding_complete) {
    const id = meta.tenant_setup?.tenantId || meta.tenant_id;
    return id ? "/onboarding?tenant_id=" + encodeURIComponent(id) : "/onboarding";
  }
  return "/home";
}

// Someone already signed in (the phone app opens at /login) goes straight in. Null when signed out or unreachable.
export async function currentHome() {
  const { data } = await supabase.auth.getSession();
  const user = data?.session?.user;
  if (!user) return null;
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
  return profile ? homeFor(profile.role, user) : null;
}

// Returns { to } or { error }.
export async function signIn(email, password) {
  clearTenantCache();   // never show a previous user's cached profile after this sign-in
  const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
  if (error) return { error: /invalid login credentials/i.test(error.message || "") ? "That email and password don't match. Try again, or reset your password." : error.message };
  const { data: profile, error: roleError } = await supabase.from("profiles").select("role").eq("id", data.user.id).maybeSingle();
  if (roleError) {
    await supabase.auth.signOut();
    return { error: "We couldn't open your account. Please try again." };
  }
  return { to: homeFor(profile?.role, data.user) };
}
