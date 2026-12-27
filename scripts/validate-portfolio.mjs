#!/usr/bin/env node
/*
 * validate-portfolio.mjs - checks project content before it reaches the site.
 *
 *   node scripts/validate-portfolio.mjs                 local projects + registry wiring
 *   node scripts/validate-portfolio.mjs --remote        also fetch every registered repo's portfolio.json
 *   node scripts/validate-portfolio.mjs --file path.json   strict check of one portfolio.json (TODOs are errors)
 *
 * Exit code 1 on any error, so it can gate CI. Warnings never fail the run.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { validatePortfolio, resolveAsset } from '../server/utils/portfolioSchema.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);

let errorCount = 0;
let warnCount = 0;
const err = (m) => { errorCount++; console.error(`  ERROR   ${m}`); };
const warn = (m) => { warnCount++; console.warn(`  warning ${m}`); };

function report(label, { errors, warnings }) {
  console.log(`\n${label}`);
  errors.forEach(err);
  warnings.forEach(warn);
  if (!errors.length && !warnings.length) console.log('  ok');
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { err(`${path.relative(root, file)}: ${e.message}`); return null; }
}

async function headOk(url) {
  const headers = process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};
  try {
    const res = await fetch(url, { method: 'HEAD', headers, signal: AbortSignal.timeout(8000) });
    return res.ok;
  } catch { return false; }
}

// Does the image the project points to actually exist?
async function checkImage(value, { repo, branch, baseDir }) {
  if (!value || /^data:/.test(value)) return;
  if (/^https?:\/\//.test(value)) return;
  if (value.startsWith('/')) {
    // A /images/... path is a portfolio-site asset; only assert it exists when
    // validating local projects (or this repo). For remote project repos, the
    // reference is intentional and the asset lives in the portfolio repo.
    if (baseDir !== undefined && !fs.existsSync(path.join(root, 'public', value))) {
      err(`image "${value}" not found in public/`);
    }
    return;
  }
  if (baseDir) {
    if (!fs.existsSync(path.join(baseDir, value))) err(`image "${value}" not found next to portfolio.json`);
  } else if (repo) {
    const url = resolveAsset(value, repo, branch);
    if (!(await headOk(url))) err(`image "${value}" not found in ${repo}@${branch}`);
  }
}

const thumb = (p) => p.images?.thumbnail || p.image || p.cover;

async function main() {
  const single = opt('--file');
  if (single) {
    const file = path.resolve(single);
    const data = readJson(file);
    if (data) {
      report(`${single} (strict)`, validatePortfolio(data, { strict: true }));
      await checkImage(thumb(data), { baseDir: path.dirname(file) });
    }
    return;
  }

  const registry = readJson(path.join(root, 'server', 'projectRegistry.json'));
  const local = readJson(path.join(root, 'server', 'data', 'projects.json'));
  if (!registry || !local) return;
  const localList = Array.isArray(local) ? local : local.projects || [];

  if (fs.existsSync(path.join(root, 'server', 'data', 'projectRegistry.json'))) {
    warn('server/data/projectRegistry.json is an unused duplicate (the server loads server/projectRegistry.json); delete it to avoid confusion');
  }

  const slugs = (registry.projects || []).map((p) => p.slug);
  slugs.filter((s, i) => slugs.indexOf(s) !== i).forEach((s) => err(`registry: duplicate slug "${s}"`));

  for (const entry of registry.projects || []) {
    if (!entry.local) continue;
    const raw = localList.find((p) => (p.slug || p.id) === entry.slug);
    if (!raw) { err(`registry lists local project "${entry.slug}" but it is missing from server/data/projects.json`); continue; }
    // The loader falls back to /images/projects/<slug>.png when no image is given, so check that file.
    const result = validatePortfolio(raw);
    result.warnings = result.warnings.filter((w) => w !== 'no thumbnail image');
    report(`local: ${entry.slug}`, result);
    await checkImage(thumb(raw) || `/images/projects/${entry.slug}.png`, {});
  }

  if (!flag('--remote')) return;
  for (const entry of registry.projects || []) {
    if (entry.local) continue;
    let found = null;
    for (const branch of entry.branch ? [entry.branch] : ['main', 'master']) {
      const url = `https://raw.githubusercontent.com/${entry.repo}/${branch}/${entry.portfolioPath || 'portfolio.json'}`;
      const headers = process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};
      try {
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
        if (res.ok) { found = { branch, data: await res.json() }; break; }
      } catch (e) { warn(`${entry.repo}: could not fetch (${e.message})`); }
    }
    if (!found) {
      console.log(`\nremote: ${entry.slug} (${entry.repo})`);
      warn('no portfolio.json on the default branch yet (project is hidden until it exists)');
      continue;
    }
    report(`remote: ${entry.slug} (${entry.repo}@${found.branch})${found.data.draft ? ' [draft]' : ''}`,
      validatePortfolio(found.data));
    await checkImage(thumb(found.data), { repo: entry.repo, branch: found.branch });
  }
}

await main();
console.log(`\n${errorCount} error(s), ${warnCount} warning(s)`);
process.exit(errorCount ? 1 : 0);
