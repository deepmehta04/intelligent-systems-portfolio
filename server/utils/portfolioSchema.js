/*
 * portfolioSchema.js - the single contract for a project's portfolio.json.
 * Used by the server (to decide what is safe to render), by the CLI scripts,
 * and mirrored by templates/portfolio.schema.json for editor autocomplete.
 *
 * validatePortfolio() never throws. It returns { errors, warnings }:
 *   errors   -> the entry is unusable; the server falls back to local data
 *   warnings -> renderable, but something looks unfinished
 * With { strict: true } (CLI / CI) leftover "TODO" placeholders become errors.
 */

export const KNOWN_STATUSES = ['In Development', 'Live', 'Active', 'Completed', 'Complete', 'Prototype', 'Archived'];
export const KNOWN_LEVELS = ['personal', 'prototype', 'production', 'client'];

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

function findTodos(value, trail = '') {
  const hits = [];
  if (typeof value === 'string') {
    if (/\bTODO\b/.test(value)) hits.push(trail || '(root)');
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => hits.push(...findTodos(v, `${trail}[${i}]`)));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      hits.push(...findTodos(v, trail ? `${trail}.${k}` : k));
    }
  }
  return hits;
}

export function validatePortfolio(raw, { strict = false } = {}) {
  const errors = [];
  const warnings = [];

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { errors: ['portfolio.json must be a JSON object'], warnings };
  }

  if (!isNonEmptyString(raw.title)) errors.push('title is required');
  if (!isNonEmptyString(raw.shortDescription || raw.subtitle)) errors.push('shortDescription is required');

  for (const key of ['tags', 'tech', 'futureImprovements']) {
    if (raw[key] !== undefined && !Array.isArray(raw[key])) errors.push(`${key} must be an array`);
  }
  if (raw.priority !== undefined && typeof raw.priority !== 'number') errors.push('priority must be a number');
  if (raw.slug !== undefined && !/^[a-z0-9][a-z0-9-]*$/.test(String(raw.slug))) {
    errors.push('slug must be lowercase letters, digits and hyphens');
  }

  if (raw.status && !KNOWN_STATUSES.includes(raw.status)) warnings.push(`unknown status "${raw.status}"`);
  if (raw.level && !KNOWN_LEVELS.includes(raw.level)) warnings.push(`unknown level "${raw.level}"`);
  if (!raw.overview?.solution && !raw.summary) warnings.push('overview.solution is empty');
  if (!raw.links?.github && !raw.github && !raw.private) warnings.push('links.github is missing');
  if (!(raw.images?.thumbnail || raw.image || raw.cover)) warnings.push('no thumbnail image');
  if (Array.isArray(raw.tech) && raw.tech.length === 0) warnings.push('tech list is empty');

  const todos = findTodos(raw);
  if (todos.length) {
    const msg = `unfinished TODO placeholders in: ${todos.join(', ')}`;
    (strict ? errors : warnings).push(msg);
  }

  return { errors, warnings };
}

/*
 * Turn an image reference from portfolio.json into something a browser can load.
 *   https://...   -> unchanged
 *   /images/x.png -> unchanged (an asset that ships with the portfolio site)
 *   docs/cover.png -> the file inside the project's own repo (raw GitHub URL)
 */
export function resolveAsset(value, repo, branch = 'main') {
  if (!isNonEmptyString(value)) return null;
  if (/^https?:\/\//i.test(value) || value.startsWith('/') || value.startsWith('data:')) return value;
  if (!repo) return value;
  return `https://raw.githubusercontent.com/${repo}/${branch}/${value.replace(/^\.\//, '')}`;
}
