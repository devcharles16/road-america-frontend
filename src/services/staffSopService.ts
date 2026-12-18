import { API_BASE_URL } from "../config/api";
import { supabase } from "../lib/supabaseClient";

/**
 * Admin/employee: the internal staff SOP as an HTML document. Served by the backend only to
 * signed-in admin and employee accounts (GET /api/admin/staff-sop); it is not in the site bundle.
 */
export async function fetchStaffSop(): Promise<string> {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  const token = data.session?.access_token;
  if (!token) throw new Error("Missing access token. Please log in again.");

  const res = await fetch(`${API_BASE_URL}/api/admin/staff-sop`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw new Error("You do not have access to the staff SOP.");
    throw new Error("Could not load the staff SOP.");
  }
  return res.text();
}
