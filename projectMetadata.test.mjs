// Tests for the project loader: schema validation, fallbacks, drafts, auto-discovery,
// cache refresh and the /refresh route. GitHub is mocked; no network or DB needed.
//   node --test projectMetadata.test.mjs
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cache from './server/cache.js';
import { validatePortfolio, resolveAsset } from './server/utils/portfolioSchema.js';
import {
  getAllProjects, getProjectBySlug, getProjectReadme, refreshProjects, __setSourcesForTests,
} from './server/services/projectMetadataService.js';
import projectsRouter from './server/routes/projects.js';

const realFetch = globalThis.fetch;
let files = {};          // 'owner/repo/branch/path' -> object | string | Error
let search = null;       // array of repos, or Error, for the topic search
let fetchLog = [];
let versionCounter = 0;

const good = (over = {}) => ({
  title: 'Demo', shortDescription: 'A demo project', status: 'Live', tags: ['x'], tech: ['Node'],
  links: { github: 'https://github.com/o/demo' }, overview: { solution: 'It works' },
  images: { thumbnail: '/images/projects/demo.png' }, ...over,
});

function mockFetch(url, opts) {
  url = String(url);
  if (url.startsWith('http://127.0.0.1')) return realFetch(url, opts);
  fetchLog.push(url);
  const respond = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

  if (url.includes('/search/repositories')) {
    if (search instanceof Error) throw search;
    return Promise.resolve(respond({ items: search || [] }));
  }
  const m = url.match(/raw\.githubusercontent\.com\/([^/]+\/[^/]+)\/([^/]+)\/([^?]+)/);
  const hit = m && files[`${m[1]}/${m[2]}/${m[3]}`];
  if (hit instanceof Error) throw hit;
  if (hit === undefined) return Promise.resolve(respond('Not Found', 404));
  return Promise.resolve(respond(hit));
}

async function setup({ registry, legacy = [] }) {
  __setSourcesForTests({ registry, legacy });
  await cache.set('project:version', `t${++versionCounter}`, 0); // fresh cache namespace per test
}

beforeEach(() => {
  files = {}; search = null; fetchLog = [];
  globalThis.fetch = mockFetch;
  delete process.env.PROJECTS_INCLUDE_DRAFTS;
  delete process.env.PROJECTS_REFRESH_TOKEN;
});
afterEach(() => { globalThis.fetch = realFetch; });

/* ---------- schema ---------- */

test('validatePortfolio: required fields and types', () => {
  assert.deepEqual(validatePortfolio(good()).errors, []);
  assert.ok(validatePortfolio({}).errors.includes('title is required'));
  assert.ok(validatePortfolio(good({ tags: 'x' })).errors.includes('tags must be an array'));
  assert.ok(validatePortfolio(good({ slug: 'Bad Slug' })).errors.some((e) => e.startsWith('slug')));
  assert.ok(validatePortfolio(null).errors.length);
});

test('validatePortfolio: TODO placeholders warn normally, error when strict', () => {
  const p = good({ overview: { solution: 'TODO: write this' } });
  assert.equal(validatePortfolio(p).errors.length, 0);
  assert.ok(validatePortfolio(p).warnings.some((w) => w.includes('TODO')));
  assert.ok(validatePortfolio(p, { strict: true }).errors.some((e) => e.includes('overview.solution')));
});

test('resolveAsset: absolute and site paths unchanged, repo-relative becomes a raw URL', () => {
  assert.equal(resolveAsset('https://x.dev/a.png', 'o/r'), 'https://x.dev/a.png');
  assert.equal(resolveAsset('/images/a.png', 'o/r'), '/images/a.png');
  assert.equal(resolveAsset('docs/cover.png', 'o/r', 'main'), 'https://raw.githubusercontent.com/o/r/main/docs/cover.png');
  assert.equal(resolveAsset('./docs/cover.png', 'o/r', 'dev'), 'https://raw.githubusercontent.com/o/r/dev/docs/cover.png');
  assert.equal(resolveAsset('', 'o/r'), null);
});

/* ---------- loading ---------- */

test('merges remote and local projects, sorted by priority, with normalized fields', async () => {
  await setup({
    registry: { projects: [{ slug: 'a', repo: 'o/a' }, { slug: 'loc', local: true }] },
    legacy: [{ id: 'loc', title: 'Local', shortDescription: 'l', priority: 5, links: { live: 'https://l.dev' }, image: '/images/projects/loc.png' }],
  });
  files['o/a/main/portfolio.json'] = good({ title: 'A', priority: 1, images: { thumbnail: 'docs/c.png' }, links: { github: 'g', live: 'https://a.dev' }, role: 'Solo' });

  const all = await getAllProjects();
  assert.deepEqual(all.map((p) => p.slug), ['a', 'loc']);
  assert.equal(all[0].image, 'https://raw.githubusercontent.com/o/a/main/docs/c.png');
  assert.equal(all[0].links.demo, 'https://a.dev');
  assert.equal(all[0].role, 'Solo');
  assert.equal(all[1].links.demo, 'https://l.dev');
});

test('invalid, unparsable or unreachable portfolio.json falls back to local data', async () => {
  await setup({
    registry: { projects: [{ slug: 'bad', repo: 'o/bad' }, { slug: 'junk', repo: 'o/junk' }, { slug: 'down', repo: 'o/down' }] },
    legacy: ['bad', 'junk', 'down'].map((s) => ({ id: s, title: s, shortDescription: 'fallback' })),
  });
  files['o/bad/main/portfolio.json'] = { shortDescription: 'no title' };
  files['o/junk/main/portfolio.json'] = '{ not json';
  files['o/down/main/portfolio.json'] = new Error('network down');

  const all = await getAllProjects();
  assert.equal(all.length, 3);
  assert.ok(all.every((p) => p._source === 'dynamic_fallback' && p.shortDescription === 'fallback'));
  assert.match(all.find((p) => p.slug === 'bad')._error, /title is required/);
});

test('falls back to master, and honours an explicit branch', async () => {
  await setup({ registry: { projects: [{ slug: 'm', repo: 'o/m' }, { slug: 'd', repo: 'o/d', branch: 'dev' }] } });
  files['o/m/master/portfolio.json'] = good({ title: 'M' });
  files['o/d/dev/portfolio.json'] = good({ title: 'D' });
  files['o/d/main/portfolio.json'] = good({ title: 'WRONG' });

  const all = await getAllProjects();
  assert.deepEqual(all.map((p) => p.title).sort(), ['D', 'M']);
  assert.ok(!fetchLog.some((u) => u.includes('/o/d/main/')));
});

test('drafts are hidden unless PROJECTS_INCLUDE_DRAFTS=1', async () => {
  const registry = { projects: [{ slug: 'wip', repo: 'o/wip' }] };
  files['o/wip/main/portfolio.json'] = good({ draft: true });

  await setup({ registry });
  assert.equal((await getAllProjects()).length, 0);

  process.env.PROJECTS_INCLUDE_DRAFTS = '1';
  await setup({ registry });
  assert.equal((await getAllProjects()).length, 1);
});

test('registered repo without portfolio.json yet is hidden (no local fallback)', async () => {
  await setup({ registry: { projects: [{ slug: 'later', repo: 'o/later' }] } });
  assert.equal((await getAllProjects()).length, 0);
});

/* ---------- discovery ---------- */

test('auto-discovers topic-tagged repos; registry wins; unready repos are skipped', async () => {
  await setup({
    registry: { discover: { enabled: true, owner: 'o', topic: 'portfolio-project' }, projects: [{ slug: 'known', repo: 'o/known' }] },
  });
  search = [
    { full_name: 'o/known', name: 'known', default_branch: 'main' },       // already registered
    { full_name: 'o/Fresh-App', name: 'Fresh-App', default_branch: 'main' },
    { full_name: 'o/notready', name: 'notready', default_branch: 'main' },  // no portfolio.json
    { full_name: 'o/old', name: 'old', default_branch: 'main', archived: true },
  ];
  files['o/known/main/portfolio.json'] = good({ title: 'Known' });
  files['o/Fresh-App/main/portfolio.json'] = good({ title: 'Fresh' });
  files['o/old/main/portfolio.json'] = good({ title: 'Old' });

  const slugs = (await getAllProjects()).map((p) => p.slug).sort();
  assert.deepEqual(slugs, ['fresh-app', 'known']);
  assert.equal((await getProjectBySlug('fresh-app')).title, 'Fresh');
});

test('a failing GitHub search never breaks registered projects', async () => {
  await setup({
    registry: { discover: { enabled: true, owner: 'o' }, projects: [{ slug: 'k', repo: 'o/k' }] },
  });
  search = new Error('search down');
  files['o/k/main/portfolio.json'] = good({ title: 'K' });
  assert.deepEqual((await getAllProjects()).map((p) => p.slug), ['k']);
});

/* ---------- cache + refresh ---------- */

test('content is cached until refreshProjects() runs, and refresh busts the CDN cache', async () => {
  await setup({ registry: { projects: [{ slug: 'c', repo: 'o/c' }] } });
  files['o/c/main/portfolio.json'] = good({ title: 'Before' });
  assert.equal((await getAllProjects())[0].title, 'Before');

  files['o/c/main/portfolio.json'] = good({ title: 'After' });
  assert.equal((await getAllProjects())[0].title, 'Before', 'still cached');

  fetchLog = [];
  const result = await refreshProjects();
  assert.equal(result.count, 1);
  assert.equal((await getAllProjects())[0].title, 'After');
  assert.ok(fetchLog.some((u) => /\?cb=r\d+/.test(u)), 'cache-buster used after refresh');
});

test('getProjectReadme reads from the project repo; local projects have none', async () => {
  await setup({
    registry: { projects: [{ slug: 'r', repo: 'o/r' }, { slug: 'loc', local: true }] },
    legacy: [{ id: 'loc', title: 'L', shortDescription: 's' }],
  });
  files['o/r/main/portfolio.json'] = good();
  files['o/r/main/README.md'] = '# Hello';
  assert.equal(await getProjectReadme('r'), '# Hello');
  assert.equal(await getProjectReadme('loc'), null);
  assert.equal(await getProjectReadme('nope'), null);
});

/* ---------- route ---------- */

test('routes: list hides internals; /refresh is disabled, token-protected, then works', async () => {
  await setup({ registry: { projects: [{ slug: 'x', repo: 'o/x' }] } });
  files['o/x/main/portfolio.json'] = good({ title: 'X' });

  const app = express();
  app.use('/api/projects', projectsRouter);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/projects`;
  try {
    const list = await (await fetch(base)).json();
    assert.equal(list.count, 1);
    assert.equal(list.projects[0]._repo, undefined);
    assert.equal(list.projects[0]._source, undefined);

    assert.equal((await fetch(`${base}/refresh`, { method: 'POST' })).status, 503);

    process.env.PROJECTS_REFRESH_TOKEN = 'secret-token';
    assert.equal((await fetch(`${base}/refresh`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(`${base}/refresh`, { method: 'POST', headers: { Authorization: 'Bearer wrong-token!' } })).status, 401);

    files['o/x/main/portfolio.json'] = good({ title: 'X2' });
    const ok = await fetch(`${base}/refresh`, { method: 'POST', headers: { Authorization: 'Bearer secret-token' } });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).count, 1);
    assert.equal((await (await fetch(`${base}/x`)).json()).title, 'X2');
    assert.equal((await fetch(`${base}/missing`)).status, 404);
  } finally {
    server.close();
  }
});
