// Internal staff SOP (booking review), for Admin → Staff SOP.
//
// The guide is served only here, to signed-in admin and employee accounts. It is not a static
// file and not part of the frontend bundle, so the live site never exposes it to anyone else.
// (The repository is public: server/content/staff-sop.html must contain no real customer data.)
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireAuth, requireOneOf } from '../middleware/auth.js';

const router = express.Router();
const SOP_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'content', 'staff-sop.html');

/**
 * ADMIN/EMPLOYEE: the staff SOP as a self-contained HTML document (no scripts). The admin
 * console shows it in a sandboxed frame.
 * GET /api/admin/staff-sop
 */
router.get('/admin/staff-sop', requireAuth, requireOneOf(['admin', 'employee']), async (_req, res) => {
  try {
    const html = await fs.readFile(SOP_PATH, 'utf8');
    res.set({
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.type('text/html; charset=utf-8').send(html);
  } catch (err) {
    console.error('Staff SOP read error:', err);
    return res.status(500).json({ message: 'Could not load the staff SOP.' });
  }
});

export default router;
