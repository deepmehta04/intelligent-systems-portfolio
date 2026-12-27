#!/usr/bin/env node
/*
 * new-project.mjs - scaffold a portfolio.json for a project repo.
 *
 *   node scripts/new-project.mjs owner/repo [--out portfolio.json] [--force]
 *
 * Pre-fills what GitHub already knows (name, description, language, topics, homepage,
 * created date) and leaves TODO markers for everything only you can write. The file is
 * created with "draft": true, so nothing appears on the live site until you finish it
 * and remove that line. Private repos need GITHUB_TOKEN in the environment.
 */
import fs from 'fs';
import path from 'path';

const args = process.argv.slice(2);
const repo = args.find((a) => /^[\w.-]+\/[\w.-]+$/.test(a));
const out = path.resolve(args.includes('--out') ? args[args.indexOf('--out') + 1] : 'portfolio.json');

if (!repo) {
  console.error('Usage: node scripts/new-project.mjs owner/repo [--out portfolio.json] [--force]');
  process.exit(1);
}
if (fs.existsSync(out) && !args.includes('--force')) {
  console.error(`${out} already exists. Use --force to overwrite.`);
  process.exit(1);
}

const headers = { Accept: 'application/vnd.github+json' };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
const res = await fetch(`https://api.github.com/repos/${repo}`, { headers });
if (res.status === 404) {
  console.error(`Repo ${repo} not found. If it is private, set GITHUB_TOKEN.`);
  process.exit(1);
}
if (!res.ok) {
  console.error(`GitHub API error ${res.status}${res.status === 403 ? ' (rate limit: set GITHUB_TOKEN)' : ''}`);
  process.exit(1);
}
const r = await res.json();

const prettify = (name) => name.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const topics = (r.topics || []).filter((t) => t !== 'portfolio-project');

const portfolio = {
  $schema: 'https://raw.githubusercontent.com/deepmehta04/intelligent-systems-portfolio/main/templates/portfolio.schema.json',
  title: prettify(r.name),
  slug: r.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
  shortDescription: r.description || 'TODO: one or two sentences for the project card',
  draft: true,
  featured: false,
  priority: 10,
  status: 'In Development',
  level: 'personal',
  role: 'TODO: e.g. Solo developer',
  startDate: r.created_at ? r.created_at.slice(0, 10) : null,
  tags: topics.length ? topics : ['TODO'],
  tech: r.language ? [r.language] : [],
  images: { thumbnail: 'docs/portfolio-cover.png', hero: null },
  links: { github: r.html_url, demo: r.homepage || null, blog: null },
  overview: {
    problem: 'TODO: what problem does this solve, and for whom?',
    solution: 'TODO: what did you build to solve it?',
  },
  details: {
    architecture: 'TODO: how it fits together, in a short paragraph',
    technicalChallenges: ['TODO: a hard problem you solved', 'TODO: another one'],
    learnings: 'TODO: what you learned',
  },
  futureImprovements: [],
};

fs.writeFileSync(out, JSON.stringify(portfolio, null, 2) + '\n');

console.log(`Created ${out}\n`);
console.log('Next steps:');
console.log('  1. Fill in every TODO, add a cover image at docs/portfolio-cover.png');
console.log(`  2. node scripts/validate-portfolio.mjs --file ${path.relative(process.cwd(), out)}`);
console.log('  3. Remove the "draft": true line when you want it public');
console.log('  4. Commit portfolio.json + the image to the repo\'s default branch');
console.log('  5. Add the GitHub topic "portfolio-project" to the repo (auto-discovery),');
console.log('     or add { "slug": "...", "repo": "' + repo + '" } to server/projectRegistry.json to control the order');
console.log('  6. Optional: copy templates/portfolio-sync.yml into the repo for instant updates');
