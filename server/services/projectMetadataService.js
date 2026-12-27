import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import cache from '../cache.js';
import { validatePortfolio, resolveAsset } from '../utils/portfolioSchema.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CACHE_TTL = parseInt(process.env.PROJECT_CACHE_TTL || '3600', 10);
const FETCH_TIMEOUT_MS = parseInt(process.env.PROJECT_FETCH_TIMEOUT_MS || '8000', 10);
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || null;
const GITHUB_RAW = 'https://raw.githubusercontent.com';
const GITHUB_API = 'https://api.github.com';
const BRANCH_FALLBACKS = ['main', 'master'];
const VERSION_KEY = 'project:version';
const DEFAULT_VERSION = 'v0';

// Drafts (portfolio.json with "draft": true) are hidden unless this is set,
// e.g. on a Vercel *preview* environment so you can review before going live.
const includeDrafts = () => process.env.PROJECTS_INCLUDE_DRAFTS === '1';

let registryCache = null;
let legacyCache = null;

function log(event, extra = {}) {
  console.error(JSON.stringify({ event, ...extra }));
}

/* ---------- local data ---------- */

async function loadRegistry() {
  if (registryCache) return registryCache;
  const regPath = path.resolve(__dirname, '..', 'projectRegistry.json');
  registryCache = JSON.parse(await fs.readFile(regPath, 'utf8'));
  return registryCache;
}

async function loadLegacyList() {
  if (!legacyCache) {
    const dataPath = path.resolve(__dirname, '..', 'data', 'projects.json');
    legacyCache = JSON.parse(await fs.readFile(dataPath, 'utf8'));
  }
  return Array.isArray(legacyCache) ? legacyCache : legacyCache.projects || [];
}

/* ---------- cache versioning ----------
 * Every cache key embeds a version string. Bumping the version (refreshProjects)
 * invalidates everything at once, with no need to enumerate keys. With Upstash
 * configured the bump is shared by all serverless instances; with the in-memory
 * backend it only affects the instance that handled the request.
 */
async function getVersion() {
  return (await cache.get(VERSION_KEY)) || DEFAULT_VERSION;
}
const k = (v, ...parts) => `project:${v}:${parts.join(':')}`;

/* ---------- GitHub ---------- */

async function ghFetch(url, { accept } = {}) {
  const headers = {};
  if (accept) headers.Accept = accept;
  if (GITHUB_TOKEN) headers.Authorization = `Bearer ${GITHUB_TOKEN}`;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (res.status === 404) return null;
  if (res.status === 403 || res.status === 429) throw new Error('GitHub rate limit exceeded');
  if (!res.ok) throw new Error(`GitHub fetch failed: ${res.status}`);
  return res;
}

function branchesFor(entry) {
  return entry.branch ? [entry.branch] : BRANCH_FALLBACKS;
}

// After a refresh, add a cache-buster so GitHub's raw CDN does not hand back a stale copy.
const bust = (v) => (v === DEFAULT_VERSION ? '' : `?cb=${encodeURIComponent(v)}`);

async function fetchRepoFile(entry, filePath, v, asText = false) {
  for (const branch of branchesFor(entry)) {
    const res = await ghFetch(`${GITHUB_RAW}/${entry.repo}/${branch}/${filePath}${bust(v)}`);
    if (res) return { branch, body: asText ? await res.text() : await res.json() };
  }
  return null;
}

async function fetchPortfolioJson(entry, v) {
  const key = k(v, 'portfolio', entry.repo);
  const cached = await cache.get(key);
  if (cached) return cached;
  const hit = await fetchRepoFile(entry, entry.portfolioPath || 'portfolio.json', v);
  if (hit) await cache.set(key, hit, CACHE_TTL);
  return hit;
}

async function fetchReadme(entry, v) {
  const key = k(v, 'readme', entry.repo);
  const cached = await cache.get(key);
  if (cached) return cached;
  const hit = await fetchRepoFile(entry, 'README.md', v, true);
  if (!hit) return null;
  await cache.set(key, hit.body, CACHE_TTL * 2);
  return hit.body;
}

/* Repos tagged with the discovery topic are picked up without touching the registry. */
async function discoverEntries(registry, v) {
  const cfg = registry.discover;
  if (!cfg?.enabled || !cfg.owner) return [];
  const key = k(v, 'discover');
  const cached = await cache.get(key);
  if (cached) return cached;

  try {
    const q = `topic:${cfg.topic || 'portfolio-project'} user:${cfg.owner}`;
    const res = await ghFetch(`${GITHUB_API}/search/repositories?q=${encodeURIComponent(q)}&per_page=50`, {
      accept: 'application/vnd.github+json',
    });
    const items = res ? (await res.json()).items || [] : [];
    const known = new Set((registry.projects || []).map((p) => (p.repo || '').toLowerCase()));
    const entries = items
      .filter((r) => !r.fork && !r.archived && !known.has(r.full_name.toLowerCase()))
      .map((r) => ({
        repo: r.full_name,
        branch: r.default_branch,
        defaultSlug: r.name.toLowerCase(),
        discovered: true,
      }));
    await cache.set(key, entries, CACHE_TTL);
    return entries;
  } catch (err) {
    // Discovery is a convenience. If GitHub's search is down or rate limited,
    // the explicitly registered projects must still render.
    log('project_discovery_error', { msg: err.message });
    return [];
  }
}

/* ---------- normalizers ---------- */

// Optional fields we pass straight through so the UI can start using them later.
function extras(raw) {
  const out = {};
  for (const key of ['role', 'team', 'period', 'level', 'private']) {
    if (raw[key] !== undefined) out[key] = raw[key];
  }
  return out;
}

function normalizeDynamic(raw, slug, { repo, branch }) {
  return {
    id: slug,
    slug: raw.slug || slug,
    title: raw.title || slug,
    shortDescription: raw.shortDescription || raw.subtitle || '',
    image: resolveAsset(raw.images?.thumbnail || raw.image || raw.cover, repo, branch)
      || `/images/projects/${slug}.png`,
    heroImage: resolveAsset(raw.images?.hero, repo, branch),
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    status: raw.status || 'Active',
    featured: raw.featured === true,
    priority: typeof raw.priority === 'number' ? raw.priority : 0,
    startDate: raw.startDate || null,
    endDate: raw.endDate || null,
    links: {
      github: raw.links?.github || raw.github || null,
      demo: raw.links?.demo || raw.links?.live || raw.demo || raw.live || null,
      blog: raw.links?.blog || null,
    },
    overview: {
      problem: raw.overview?.problem || '',
      solution: raw.overview?.solution || raw.summary || '',
    },
    details: {
      architecture: raw.details?.architecture || raw.architecture || '',
      technicalChallenges: raw.details?.technicalChallenges ||
        (Array.isArray(raw.highlights) ? raw.highlights : []),
      learnings: raw.details?.learnings || raw.learning?.join(' ') || '',
    },
    tech: Array.isArray(raw.tech) ? raw.tech : [],
    futureImprovements: Array.isArray(raw.futureImprovements) ? raw.futureImprovements : [],
    ...extras(raw),
    _source: 'dynamic',
    _repo: repo,
    _branch: branch,
  };
}

function normalizeLegacy(raw) {
  return {
    id: raw.id || raw.slug,
    slug: raw.slug || raw.id,
    title: raw.title || 'Untitled',
    shortDescription: raw.shortDescription || '',
    image: raw.image || raw.images?.thumbnail || raw.cover || `/images/projects/${raw.id || raw.slug}.png`,
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    status: raw.status || 'Active',
    featured: raw.featured === true,
    priority: typeof raw.priority === 'number' ? raw.priority : 0,
    startDate: raw.startDate || null,
    endDate: raw.endDate || null,
    links: {
      github: raw.links?.github || null,
      demo: raw.links?.demo || raw.links?.live || null,
      blog: raw.links?.blog || null,
    },
    overview: {
      problem: raw.overview?.problem || '',
      solution: raw.overview?.solution || '',
    },
    details: {
      architecture: raw.details?.architecture || raw.architecture || '',
      technicalChallenges: raw.details?.technicalChallenges ||
        (Array.isArray(raw.challenges) ? raw.challenges : []),
      learnings: raw.details?.learnings || raw.learnings || '',
    },
    tech: Array.isArray(raw.tech) ? raw.tech : [],
    futureImprovements: Array.isArray(raw.futureImprovements) ? raw.futureImprovements : [],
    ...extras(raw),
    _source: 'legacy',
  };
}

/* ---------- loading one entry ---------- */

function legacyFallback(legacyList, slug, error) {
  const raw = legacyList.find((p) => (p.slug || p.id) === slug);
  if (!raw) return null;
  const normalized = normalizeLegacy(raw);
  normalized._source = 'dynamic_fallback';
  if (error) normalized._error = error;
  return normalized;
}

async function loadEntry(entry, legacyList, v) {
  if (entry.local) {
    const raw = legacyList.find((p) => (p.slug || p.id) === entry.slug);
    if (!raw) {
      log('project_local_missing', { slug: entry.slug });
      return null;
    }
    return normalizeLegacy(raw);
  }

  try {
    const hit = await fetchPortfolioJson(entry, v);
    if (!hit) {
      // Registered but no portfolio.json yet -> use local fallback if one exists.
      // A discovered repo with no portfolio.json is simply "not ready", so skip it.
      return entry.discovered ? null : legacyFallback(legacyList, entry.slug);
    }

    const { errors, warnings } = validatePortfolio(hit.body);
    if (warnings.length) log('project_portfolio_warnings', { repo: entry.repo, warnings });
    if (errors.length) throw new Error(`invalid portfolio.json: ${errors.join('; ')}`);

    if (hit.body.draft === true && !includeDrafts()) return null;

    const slug = entry.slug || hit.body.slug || entry.defaultSlug;
    return normalizeDynamic(hit.body, slug, { repo: entry.repo, branch: hit.branch });
  } catch (err) {
    log('project_metadata_error', { repo: entry.repo, slug: entry.slug, msg: err.message });
    return legacyFallback(legacyList, entry.slug, err.message);
  }
}

/* ---------- public API ---------- */

export async function getAllProjects() {
  const v = await getVersion();
  const cacheKey = k(v, 'all');
  const cached = await cache.get(cacheKey);
  if (cached) return cached;

  const registry = await loadRegistry();
  const legacyList = await loadLegacyList();
  const discovered = await discoverEntries(registry, v);
  const entries = [...(registry.projects || []), ...discovered];

  const loaded = await Promise.all(entries.map((e) => loadEntry(e, legacyList, v)));

  const seen = new Set();
  const results = [];
  for (const project of loaded) {
    if (!project || seen.has(project.slug)) continue; // registry entries win over discovered ones
    seen.add(project.slug);
    results.push(project);
  }

  // Lower priority number = shown first. Unset (0) sorts last. Stable for ties.
  results.sort((a, b) => (a.priority || 999) - (b.priority || 999));
  await cache.set(cacheKey, results, CACHE_TTL);
  return results;
}

export async function getProjectBySlug(slug) {
  const v = await getVersion();
  const cacheKey = k(v, 'slug', slug);
  const cached = await cache.get(cacheKey);
  if (cached) return cached;

  const registry = await loadRegistry();
  const entry = (registry.projects || []).find((p) => p.slug === slug);

  let result;
  if (entry) {
    result = await loadEntry(entry, await loadLegacyList(), v);
  } else {
    // Might be a discovered project: its slug lives inside its portfolio.json.
    result = (await getAllProjects()).find((p) => p.slug === slug) || null;
  }
  if (result) await cache.set(cacheKey, result, CACHE_TTL);
  return result;
}

export async function getProjectReadme(slug) {
  const project = await getProjectBySlug(slug);
  if (!project?._repo) return null; // local projects have no README source
  const v = await getVersion();
  try {
    return await fetchReadme({ repo: project._repo, branch: project._branch }, v);
  } catch (err) {
    log('project_readme_error', { slug, msg: err.message });
    return null;
  }
}

/* Clear every project cache, then warm it so the next visitor is fast. */
export async function refreshProjects() {
  const version = `r${Date.now()}`;
  await cache.set(VERSION_KEY, version, 0);
  // registry + local data only change on deploy, so only the GitHub-backed caches need clearing
  const projects = await getAllProjects();
  return { version, count: projects.length, slugs: projects.map((p) => p.slug) };
}

export function invalidateCache() {
  registryCache = null;
  legacyCache = null;
}

// Test hook: inject registry / local data without touching disk.
export function __setSourcesForTests({ registry, legacy }) {
  registryCache = registry ?? null;
  legacyCache = legacy ?? null;
}
