// Reads the Behance profile and writes projects.js for the website.
// Runs on GitHub Actions (see .github/workflows/sync-behance.yml) or locally:
//   npm install && npx playwright install chromium && npm run sync
//
// Behance is the source of truth. Things Behance doesn't know (which projects
// are featured, the short title, the category) live in project-overrides.json.

import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USER = 'shadyosama10';
const OUT = path.join(ROOT, 'projects.js');
const OVERRIDES = path.join(ROOT, 'project-overrides.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const coverUrl = hash => `https://mir-s3-cdn-cf.behance.net/projects/max_808_webp/${hash}`;
const log = (...a) => console.log('[sync]', ...a);

// ---------- RSS: titles, links, covers, short descriptions (never blocked so far) ----------
async function fromRss() {
  const res = await fetch(`https://www.behance.net/feeds/user?username=${USER}`, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`RSS ${res.status}`);
  const xml = await res.text();
  const cdata = (s, tag) => (s.match(new RegExp(`<${tag}><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></${tag}>`)) || [])[1] || '';
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, it]) => {
    const link = cdata(it, 'link');
    const desc = cdata(it, 'description');
    const img = (desc.match(/src='([^']+)'/) || [])[1] || '';
    return {
      id: (link.match(/gallery\/(\d+)/) || [])[1],
      fullTitle: cdata(it, 'title'),
      link,
      coverHash: img.split('/').pop(),
      description: desc.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
    };
  }).filter(p => p.id);
}

// ---------- Browser: order, covers, full descriptions and every video ----------
async function fromBrowser(rss) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ userAgent: UA, locale: 'en-US' });
  const page = await ctx.newPage();
  try {
    await page.goto(`https://www.behance.net/${USER}/projects`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('a[href*="/gallery/"]', { timeout: 30000 });
    for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 4000); await page.waitForTimeout(700); } // load lazy rows
    const list = await page.$$eval('article', arts => arts.map(a => {
      const l = a.querySelector('a[href*="/gallery/"]');
      const img = a.querySelector('img');
      const src = (img?.getAttribute('srcset') || img?.src || '').split(',').map(s => s.trim().split(' ')[0]).pop() || '';
      return l && { id: (l.href.match(/gallery\/(\d+)/) || [])[1], fullTitle: img?.alt || '', link: l.href.split('?')[0], coverHash: src.split('/').pop() };
    }).filter(Boolean));
    if (!list.length) throw new Error('no projects found on profile page');

    const out = [];
    for (const p of list) {
      // Fetch from inside the page so the request carries Behance's cookies.
      const html = await page.evaluate(u => fetch(u).then(r => r.ok ? r.text() : ''), `/gallery/${p.id}/a`);
      const videos = [...new Set((html.match(/www-ccv\.adobe\.io\/v1\/player\/ccv\/[A-Za-z0-9_-]+/g) || []).map(s => s.split('/').pop()))];
      const m = html.match(/"description"\s*:\s*"((?:[^"\\]|\\.){20,})"/);
      let full = '';
      if (m) { try { full = JSON.parse(`"${m[1]}"`); } catch { full = m[1]; } }
      // Behance double-escapes this field, so undo what JSON.parse left behind.
      full = full.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\//g, '/')
        .replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'")
        .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      // Sometimes Behance serves this text with symbols like — and • turned into "?".
      // Don't let that broken copy overwrite the good text the site already has.
      const garbled = /\s\?\s|\uFFFD/.test(full);
      const fallback = rss.find(r => r.id === p.id);
      out.push({ ...p, videos, garbled, description: garbled ? '' : (full || fallback?.description || '') });
      log(`${p.id} ${videos.length} videos`);
    }
    return out;
  } finally {
    await browser.close();
  }
}

// ---------- helpers ----------
function splitTitle(full) {
  const parts = full.split(/\s+[|—–]\s+/);
  return parts.length > 1 ? { title: parts[0].trim(), subtitle: parts.slice(1).join(' — ').trim() } : { title: full.trim(), subtitle: '' };
}
function guessCategory(text) {
  const t = text.toLowerCase();
  if (/\bai\b/.test(t)) return 'AI Video';
  if (/motion/.test(t)) return 'Motion Graphics';
  if (/cinematic|film/.test(t)) return 'Cinematic';
  if (/brand|promo|commercial|cosmetic/.test(t)) return 'Commercial';
  if (/reel|social|tiktok/.test(t)) return 'Social Media';
  return 'Video';
}
// Splits "...intro text. My role included: • a • b  Software used: X Y" into parts.
function parseDescription(raw) {
  const text = raw.replace(/\r/g, '');
  const roleM = text.match(/(?:my role[^:\n]*:)\s*\n?((?:\s*[•\-–]\s*.+\n?)+)/i);
  const toolsM = text.match(/(?:software(?: & tools)?(?: used)?|tools used)\s*:[ \t]*\n?((?:[ \t]*\S.*(?:\n|$)){1,6})/i);
  const role = roleM ? roleM[1].split('\n').map(s => s.replace(/^\s*[•\-–]\s*/, '').trim()).filter(Boolean) : null;
  const tools = toolsM ? toolsM[1].split('\n').map(s => s.replace(/^Adobe\s+/i, '').trim()).filter(s => s && !/:$/.test(s)).slice(0, 6) : null;
  let intro = text.split(/\n\s*(?:my role|software|tools used)/i)[0];
  intro = intro.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
  if (intro && intro[0] === intro[0].toLowerCase()) intro = 'A ' + intro; // "complete AI video..." -> "A complete AI video..."
  return { intro, role, tools };
}

// ---------- main ----------
const overrides = fs.existsSync(OVERRIDES) ? JSON.parse(fs.readFileSync(OVERRIDES, 'utf8')) : {};
const previous = (() => { // last good data, so a failed video scrape never wipes videos off the site
  try { const s = fs.readFileSync(OUT, 'utf8'); return JSON.parse(s.slice(s.indexOf('['), s.lastIndexOf(']') + 1)); } catch { return []; }
})();

const rss = await fromRss();
log(`RSS: ${rss.length} projects`);
let scraped = null;
try { scraped = await fromBrowser(rss); log(`browser: ${scraped.length} projects`); }
catch (e) { log('browser scrape failed, using RSS only:', e.message); }

const source = scraped || rss;
if (!source.length) { log('nothing found, leaving the site as it is'); process.exit(0); }

const projects = source.map(p => {
  const o = overrides[p.id] || {};
  const prev = previous.find(x => x.link?.includes(`/gallery/${p.id}/`)) || {};
  const { title, subtitle } = splitTitle(p.fullTitle);
  const parsed = p.garbled ? {} : parseDescription(p.description || '');
  if (p.garbled) log(`${p.id} text came back garbled, keeping the previous description`);
  const videos = p.videos?.length ? p.videos : (prev.videos || []);
  return {
    title: o.title || title,
    subtitle: o.subtitle ?? subtitle,
    category: o.category || prev.category || guessCategory(p.fullTitle + ' ' + p.description),
    image: p.coverHash ? coverUrl(p.coverHash) : prev.image,
    link: p.link.replace(/^http:/, 'https:'),
    description: o.description || parsed.intro || prev.description || '',
    videos,
    ...((o.role || parsed.role || prev.role) && { role: o.role || parsed.role || prev.role }),
    ...((o.tools || parsed.tools || prev.tools) && { tools: o.tools || parsed.tools || prev.tools }),
    ...(o.featured && { featured: true }),
  };
});

const body = `// AUTO-GENERATED from Behance by scripts/sync-behance.mjs. Don't edit by hand:
// change the project on Behance, or edit project-overrides.json.
window.PROJECTS = ${JSON.stringify(projects, null, 2)};
`;
const before = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
if (before === body) log('no changes');
else { fs.writeFileSync(OUT, body); log(`wrote ${projects.length} projects, ${projects.reduce((n, p) => n + p.videos.length, 0)} videos`); }
