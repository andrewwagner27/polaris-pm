import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

export const supabase = createClient(supabaseUrl, supabaseAnonKey)

// The signed-in user from the stored session (no network round trip, unlike auth.getUser()). For deciding what to show;
// the database checks every request itself. The landlord guard still verifies the account with the server.
export async function sessionUser() {
  const { data, error } = await supabase.auth.getSession()
  return { user: data?.session?.user ?? null, error }
}

// Headers for calls to our own /api/* routes — attaches the current session JWT.
export async function authHeaders() {
  const { data: { session } } = await supabase.auth.getSession()
  return {
    'Content-Type': 'application/json',
    ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
  }
}
