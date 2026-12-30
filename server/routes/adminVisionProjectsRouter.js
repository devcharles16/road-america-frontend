// Admin-only "Vision & Projects" API. Mounted at /api/admin/vision-projects
// behind requireAuth + requireRole('admin') (see index.js), so every route
// here already has an authenticated admin in req.user.
//
// The person recorded in the change history always comes from the
// authenticated session, never from the request body.
import express from 'express';
import supabase from '../supabaseClient.js';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  createProject,
  getProject,
  listHistory,
  loadOverview,
  updateProject,
} from '../utils/visionProjects.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createAdminVisionProjectsRouter(db = supabase) {
  const router = express.Router();

  // Private business information: never cache in browsers or proxies.
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store, private');
    next();
  });

  function actorFrom(req) {
    return { id: req.user.id, label: req.user.email || `admin ${req.user.id}` };
  }

  function sendError(res, err, context) {
    if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
    if (err instanceof NotFoundError) return res.status(404).json({ error: err.message });
    if (err instanceof ConflictError) return res.status(409).json({ error: err.message });
    console.error(`[vision-projects] ${context} failed:`, err?.message || err);
    return res.status(500).json({ error: 'Unable to complete this request right now.' });
  }

  function requireUuid(req, res) {
    if (!UUID_RE.test(req.params.id || '')) {
      res.status(400).json({ error: 'Invalid project id' });
      return false;
    }
    return true;
  }

  router.get('/', async (_req, res) => {
    try {
      return res.json(await loadOverview(db));
    } catch (err) {
      return sendError(res, err, 'load overview');
    }
  });

  router.get('/history', async (req, res) => {
    try {
      const projectId = req.query.projectId ? String(req.query.projectId) : null;
      if (projectId && !UUID_RE.test(projectId)) return res.status(400).json({ error: 'Invalid project id' });
      return res.json({ history: await listHistory(db, { projectId, limit: req.query.limit }) });
    } catch (err) {
      return sendError(res, err, 'load history');
    }
  });

  router.get('/projects/:id', async (req, res) => {
    if (!requireUuid(req, res)) return;
    try {
      return res.json({ project: await getProject(db, req.params.id) });
    } catch (err) {
      return sendError(res, err, 'load project');
    }
  });

  router.post('/projects', async (req, res) => {
    try {
      const created = await createProject(db, {
        changes: req.body?.changes,
        note: req.body?.note,
        actor: actorFrom(req),
      });
      return res.status(201).json({ project: await getProject(db, created.id) });
    } catch (err) {
      return sendError(res, err, 'create project');
    }
  });

  router.patch('/projects/:id', async (req, res) => {
    if (!requireUuid(req, res)) return;
    try {
      await updateProject(db, {
        id: req.params.id,
        expectedVersion: req.body?.expectedVersion,
        changes: req.body?.changes ?? {},
        note: req.body?.note,
        actor: actorFrom(req),
      });
      return res.json({ project: await getProject(db, req.params.id) });
    } catch (err) {
      return sendError(res, err, 'update project');
    }
  });

  return router;
}

export default createAdminVisionProjectsRouter();
