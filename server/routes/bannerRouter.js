// PUT /api/admin/banner: staff (admin or employee) update the site-wide
// banner. Replaces the browser's direct write to the banners table, which the
// database allowed for ANY signed-in account (including customers). Reading
// the banner stays public and unchanged (the site reads it directly).
import express from "express";
import supabase from "../supabaseClient.js";
import { requireAuth, requireOneOf } from "../middleware/auth.js";

const router = express.Router();
export const BANNER_TYPES = ["warning", "info", "error"];
export const MAX_BANNER_MESSAGE = 500;

router.put("/admin/banner", requireAuth, requireOneOf(["admin", "employee"]), async (req, res) => {
  const { message, is_active, type } = req.body || {};
  const update = {};
  if (message !== undefined) {
    if (typeof message !== "string" || message.length > MAX_BANNER_MESSAGE) {
      return res.status(400).json({ error: `Message must be text of at most ${MAX_BANNER_MESSAGE} characters.` });
    }
    update.message = message;
  }
  if (is_active !== undefined) {
    if (typeof is_active !== "boolean") return res.status(400).json({ error: "is_active must be true or false." });
    update.is_active = is_active;
  }
  if (type !== undefined) {
    if (!BANNER_TYPES.includes(type)) return res.status(400).json({ error: "Unsupported banner type." });
    update.type = type;
  }
  if (Object.keys(update).length === 0) return res.status(400).json({ error: "Nothing to update." });

  try {
    const { data, error } = await supabase
      .from("banners")
      .upsert({ id: 1, ...update })
      .select()
      .single();
    if (error) throw error;
    return res.json(data);
  } catch (err) {
    console.error("banner update error:", err);
    return res.status(500).json({ error: "Failed to update the banner." });
  }
});

export default router;
