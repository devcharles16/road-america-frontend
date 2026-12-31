// src/layouts/AdminLayout.tsx
import { NavLink, Outlet } from "react-router-dom";
import Header from "../components/Header";
import { useAuth } from "../context/AuthContext";

// roles: who sees the link. Matches the routes in App.tsx (Users is admin-only).
const adminNavItems = [
  { label: "Dashboard", to: "/admin", roles: ["admin", "employee"] },
  { label: "Vision & Projects", to: "/admin/vision", roles: ["admin"] },
  { label: "Customer Journey", to: "/admin/journey", roles: ["admin"] },
  { label: "Shipments", to: "/admin/shipments", roles: ["admin", "employee"] },
  { label: "Bookings", to: "/admin/bookings", roles: ["admin", "employee"] },
  { label: "Staff SOP", to: "/admin/sop", roles: ["admin", "employee"] },
  { label: "Blog Articles", to: "/admin/blog", roles: ["admin", "employee"] },
  { label: "Banner", to: "/admin/banner", roles: ["admin", "employee"] },
  { label: "Users", to: "/admin/users", roles: ["admin"] },
  // you can add more later, e.g. { label: "Notifications", to: "/admin/notifications" }
];

export default function AdminLayout() {
  const { role } = useAuth();
  const navItems = adminNavItems.filter((item) => role != null && item.roles.includes(role));
  return (
    <div className="min-h-screen bg-brand-dark text-text-primary flex">
      {/* Sidebar */}
      <aside className="hidden md:flex w-64 flex-col border-r border-[#172B3D]/10 bg-background-warm">
        <div className="px-6 py-5 border-b border-[#172B3D]/10">
          <p className="text-[11px] uppercase tracking-[0.2em] text-text-supporting">
            Road America Auto Transport
          </p>
          <p className="mt-1 text-sm font-semibold">Admin Console</p>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 text-sm">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === "/admin"}
              className={({ isActive }) =>
                [
                  "flex items-center gap-2 rounded-xl px-3 py-2 transition",
                  "border border-transparent",
                  isActive
                    ? "bg-[#172B3D]/5 border-brand-redSoft text-text-primary"
                    : "text-text-muted hover:text-text-primary hover:bg-[#172B3D]/5",
                ].join(" ")
              }
            >
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-brand-redSoft" />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="px-6 py-4 border-t border-[#172B3D]/10 text-[11px] text-text-muted">
          <p>Signed in as {role === "admin" ? "Admin" : "Staff"}</p>
        </div>
      </aside>

      {/* Mobile top bar + content */}
      <div className="flex-1 flex flex-col">
        {/* Simple mobile header; you can make this fancier later */}
        <Header />

        {/* Narrow screens: the sidebar is hidden, so the same links show as a scrollable bar. */}
        <nav aria-label="Admin console" className="md:hidden flex gap-2 overflow-x-auto border-b border-[#172B3D]/10 bg-background-warm px-4 py-2 text-sm">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === "/admin"}
              className={({ isActive }) =>
                [
                  "whitespace-nowrap rounded-lg px-3 py-1.5 border",
                  isActive ? "border-brand-redSoft text-text-primary bg-white" : "border-transparent text-text-muted",
                ].join(" ")
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>

        <main className="flex-1 px-4 py-6 md:px-8 md:py-8 bg-white">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
