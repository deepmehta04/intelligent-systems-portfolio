import express from 'express';
import crypto from 'crypto';
import {
  getAllProjects,
  getProjectBySlug,
  getProjectReadme,
  refreshProjects,
} from '../services/projectMetadataService.js';

const router = express.Router();

function log(event, extra = {}) {
  console.log(JSON.stringify({
    event: `projects.${event}`,
    timestamp: new Date().toISOString(),
    ...extra,
  }));
}


// Called by a project repo's GitHub Action after a push, so a content change
// shows up in seconds instead of waiting for the cache to expire.
// Disabled (503) until PROJECTS_REFRESH_TOKEN is set.
function checkRefreshToken(req) {
  const expected = process.env.PROJECTS_REFRESH_TOKEN;
  if (!expected) return 'disabled';
  const given = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

router.post('/refresh', async (req, res) => {
  const auth = checkRefreshToken(req);
  if (auth === 'disabled') return res.status(503).json({ error: 'Refresh is not configured' });
  if (!auth) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const result = await refreshProjects();
    log('refreshed', { count: result.count });
    res.json({ ok: true, ...result });
  } catch (err) {
    log('refresh_error', { msg: err.message });
    res.status(500).json({ error: 'Refresh failed' });
  }
});

router.get('/', async (req, res) => {
  try {
    log('list_requested');
    const projects = await getAllProjects();
    const clean = projects.map(({ _source, _error, _repo, _branch, ...rest }) => rest);
    res.json({ projects: clean, count: clean.length });
  } catch (err) {
    log('list_error', { msg: err.message });
    res.status(500).json({ error: 'Failed to load projects' });
  }
});

router.get('/:slug', async (req, res) => {
  const { slug } = req.params;
  try {
    log('detail_requested', { slug });
    const project = await getProjectBySlug(slug);
    if (!project) {
      return res.status(404).json({ error: `Project '${slug}' not found` });
    }
    const { _source, _error, _repo, _branch, ...clean } = project;
    res.json(clean);
  } catch (err) {
    log('detail_error', { slug, msg: err.message });
    res.status(500).json({ error: `Failed to load project: ${slug}` });
  }
});

router.get('/:slug/readme', async (req, res) => {
  const { slug } = req.params;
  try {
    log('readme_requested', { slug });
    const readme = await getProjectReadme(slug);
    if (readme === null) {
      return res.status(404).json({ error: `README not found for project: ${slug}` });
    }
    res.json({ slug, readme });
  } catch (err) {
    log('readme_error', { slug, msg: err.message });
    res.status(500).json({ error: `Failed to load README for project: ${slug}` });
  }
});

export default router;
