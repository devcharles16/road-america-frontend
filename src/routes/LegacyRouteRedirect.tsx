// Sends a legacy "/auto-transport-<city>-to-<city>" URL to the route's one
// canonical page, keeping the query string (UTM tags) and hash. Replaces the
// history entry so Back does not bounce. Before this, each legacy URL
// rendered a full copy of the route page (duplicate content, canonical only).
//
// This is a client-side redirect: the host still answers the legacy URL with
// 200. A server-side 301 (netlify.toml) is the stronger signal and is a
// separate hosting change.
import { Navigate, useLocation } from "react-router-dom";

export default function LegacyRouteRedirect({ to }: { to: string }) {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: to, search, hash }} replace />;
}
