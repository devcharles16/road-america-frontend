import { supabase } from "../lib/supabaseClient";
import { fetchWithAuth } from "./apiClient";

export type BannerSettings = {
    id: number;
    message: string;
    is_active: boolean;
    type: "warning" | "info" | "error";
};

export const bannerService = {
    async getSettings(): Promise<BannerSettings | null> {
        const { data, error } = await supabase
            .from("banners")
            .select("*")
            .single();

        if (error) {
            console.error("Error fetching banner settings:", error);
            return null;
        }
        return data;
    },

    // Staff-only backend endpoint (the database no longer lets signed-in
    // browsers write the banner directly).
    async updateSettings(settings: Partial<BannerSettings>) {
        const { message, is_active, type } = settings;
        const res = await fetchWithAuth("/api/admin/banner", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ message, is_active, type }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
            throw new Error(body?.error || `Failed to update the banner (error ${res.status})`);
        }
        return body as BannerSettings;
    },
};
