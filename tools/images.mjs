#!/usr/bin/env node
// Every photo or graphic on the pages is served as AVIF and WebP; JPG/PNG/GIF stay only as the fallback <img>.
// Usage: node tools/images.mjs            convert what is missing and fix the markup (local use, verify.mjs runs it)
//        node tools/images.mjs --check    only report (check.mjs, CI); exit 1 when something is missing
// What counts: every <img> in src/**/*.html (partials too) whose src/srcset is a .jpg/.jpeg/.png/.gif file in src/.
//   It must sit in a <picture> with <source type="image/avif"> and <source type="image/webp"> whose files exist.
//   The fix makes x.avif and x.webp next to x.jpg (same size, metadata dropped, EXIF rotation applied)
//   and wraps the <img> (or fills its <picture>); srcset and sizes are copied to the sources.
// Not touched: SVG, images already in AVIF/WebP, og.png and the icons (meta tags need PNG), remote images,
//   images in CSS (reported: use AVIF/WebP there yourself), a <picture> with art-direction <source media>.
// Replacing a photo: delete its old .avif/.webp first, or they are kept as they are.
// Encoders: cwebp + avifenc (brew install webp libavif), or ffmpeg as a fallback.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SRC, walk, read, rel } from './lib.mjs';

const RASTER = /\.(jpe?g|png|gif)$/i;
const FORMATS = [['avif', 'image/avif'], ['webp', 'image/webp']];
const swapExt = (url, ext) => url.replace(/\.(jpe?g|png|gif)(?=$|[?#])/i, `.${ext}`);

/** src/ file a URL in a page points at, or null (remote, other {{KEY}}, outside src/). */
// A partial's relative URLs are relative to the page that includes it: taken as a page in src/.
const baseOf = (page) => (rel(page).startsWith('_partials/') ? SRC : dirname(page));
function fileOf(url, page) {
  url = url.trim().split(/[?#]/)[0];
  if (!url || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) return null;
  let p;
  try {
    if (url.startsWith('{{ROOT}}')) p = join(SRC, decodeURI(url.slice(8)));
    else if (url.includes('{{')) return null;
    else if (url.startsWith('/')) p = join(SRC, decodeURI(url));
    else p = resolve(baseOf(page), decodeURI(url));
  } catch { return null; }
  return p.startsWith(SRC + sep) ? p : null;
}
const srcsetUrls = (v) => v.split(',').map((s) => s.trim().split(/\s+/)[0]).filter(Boolean);
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`, 'is'))?.[2];

/** The <picture> around position i of html: { start, openEnd, end } or null. */
function enclosingPicture(html, i) {
  const open = html.lastIndexOf('<picture', i);
  if (open < 0 || html.lastIndexOf('</picture>', i) > open) return null;
  const end = html.indexOf('</picture>', i);
  if (end < 0) return null;
  return { start: open, openEnd: html.indexOf('>', open) + 1, end };
}

/**
 * Scans src/ pages. Returns { problems: [text], todo: [{ page, index, tag, files, urls, picture }] }.
 * todo items are the <img> tags the fix can handle; problems are the ones it cannot (and CSS images).
 */
export function scanImages() {
  const problems = [];
  const todo = [];
  for (const page of walk(SRC).filter((p) => p.endsWith('.html'))) {
    const html = read(page);
    const masked = html.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
    for (const m of masked.matchAll(/<img\b[^>]*>/gis)) {
      const tag = html.slice(m.index, m.index + m[0].length);
      const urls = [attr(tag, 'src'), ...srcsetUrls(attr(tag, 'srcset') || '')].filter(Boolean);
      const raster = urls.filter((u) => RASTER.test(u.split(/[?#]/)[0]) && fileOf(u, page));
      if (!raster.length) continue;
      const where = `${rel(page)}: ${attr(tag, 'src')}`;
      const files = raster.map((u) => fileOf(u, page));
      const missing = files.filter((f) => !existsSync(f));
      if (missing.length) { problems.push(`${where}: file not found (${missing.map((f) => rel(f)).join(', ')})`); continue; }
      const pic = enclosingPicture(masked, m.index);
      const inner = pic ? masked.slice(pic.openEnd, m.index) : '';
      const sources = [...inner.matchAll(/<source\b[^>]*>/gi)].map((s) => s[0]);
      const done = FORMATS.every(([ext, type]) => sources.some((s) => attr(s, 'type') === type)) &&
        files.every((f) => FORMATS.every(([ext]) => existsSync(swapExt(f, ext))));
      if (done) continue;
      if (sources.some((s) => attr(s, 'media') || !/^image\/(avif|webp)$/.test(attr(s, 'type') || ''))) {
        problems.push(`${where}: <picture> has other <source> tags (art direction); add AVIF/WebP sources by hand`);
        continue;
      }
      todo.push({ page, index: m.index, tag, files, picture: pic });
    }
  }
  for (const css of walk(SRC).filter((p) => p.endsWith('.css'))) {
    for (const m of read(css).matchAll(/url\(\s*["']?([^"')]+?)["']?\s*\)/gi)) {
      if (RASTER.test(m[1].split(/[?#]/)[0]) && !m[1].startsWith('data:')) problems.push(`${rel(css)}: url(${m[1]}) — use the .avif/.webp version (node tools/images.mjs makes the files)`);
    }
  }
  return { problems, todo };
}

// ── Encoding ───────────────────────────────────────────────────────────────
const has = (cmd) => spawnSync(cmd, ['-version'], { stdio: 'ignore' }).error === undefined;
let enc;
function encoders() {
  if (!enc) enc = { cwebp: has('cwebp'), avifenc: has('avifenc'), ffmpeg: has('ffmpeg') };
  return enc;
}
const exec = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${(r.stderr || r.stdout || r.error?.message || '').trim().split('\n').slice(-3).join(' ')}`);
};

/** EXIF orientation (1-8) of a JPEG, 1 when absent. */
function orientation(file) {
  const b = readFileSync(file);
  if (b[0] !== 0xff || b[1] !== 0xd8) return 1;
  for (let i = 2; i + 4 < b.length;) {
    if (b[i] !== 0xff) return 1;
    const marker = b[i + 1], len = b.readUInt16BE(i + 2);
    if (marker === 0xe1 && b.toString('latin1', i + 4, i + 10) === 'Exif\0\0') {
      const t = i + 10, le = b.toString('latin1', t, t + 2) === 'II';
      const u16 = (o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
      const u32 = (o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
      const ifd = t + u32(t + 4);
      for (let k = 0, n = u16(ifd); k < n; k++) if (u16(ifd + 2 + k * 12) === 0x0112) return u16(ifd + 2 + k * 12 + 8) || 1;
      return 1;
    }
    if (marker === 0xda) return 1;
    i += 2 + len;
  }
  return 1;
}
const ROTATE = { 2: 'hflip', 3: 'hflip,vflip', 4: 'vflip', 5: 'transpose=0', 6: 'transpose=1', 7: 'transpose=3', 8: 'transpose=2' };

function convert(file) {
  const e = encoders();
  const made = [];
  let input = file, tmp;
  try {
    const o = /\.jpe?g$/i.test(file) ? orientation(file) : 1;
    if (o !== 1) {
      if (!e.ffmpeg) throw new Error('the photo is stored rotated (EXIF); ffmpeg is needed to turn it upright: brew install ffmpeg');
      tmp = mkdtempSync(join(tmpdir(), 'images-'));
      input = join(tmp, 'upright.png');
      exec('ffmpeg', ['-v', 'error', '-noautorotate', '-i', file, '-vf', ROTATE[o], '-frames:v', '1', '-y', input]);
    }
    const gif = /\.gif$/i.test(file);
    for (const [ext] of FORMATS) {
      const out = swapExt(file, ext);
      if (existsSync(out)) continue;
      if (ext === 'webp' && e.cwebp && !gif) exec('cwebp', ['-quiet', '-q', '80', '-m', '6', '-mt', '-metadata', 'none', input, '-o', out]);
      else if (ext === 'avif' && e.avifenc && !gif) exec('avifenc', ['-q', '60', '-s', '6', '-j', 'all', '--ignore-exif', '--ignore-xmp', input, out]);
      else if (e.ffmpeg) {
        const codec = ext === 'webp' ? ['-c:v', 'libwebp', '-quality', '80', ...(gif ? ['-loop', '0'] : [])] : ['-c:v', 'libaom-av1', '-still-picture', gif ? '0' : '1', '-crf', '30', '-cpu-used', '6'];
        exec('ffmpeg', ['-v', 'error', '-i', input, ...(gif ? [] : ['-frames:v', '1']), '-map_metadata', '-1', ...codec, '-y', out]);
      } else throw new Error('no image encoder found: brew install webp libavif (or ffmpeg)');
      made.push(out);
    }
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
  return made;
}

/** The markup for one <img>: a <picture> with AVIF and WebP sources, or the sources to put into its existing <picture>. */
function sourcesFor(tag) {
  const srcset = attr(tag, 'srcset') || attr(tag, 'src');
  const sizes = attr(tag, 'sizes');
  return FORMATS.map(([ext, type]) => {
    const set = srcset.split(',').map((s) => s.trim()).filter(Boolean).map((s) => { const [u, ...d] = s.split(/\s+/); return [swapExt(u, ext), ...d].join(' '); }).join(', ');
    return `<source type="${type}" srcset="${set}"${sizes ? ` sizes="${sizes}"` : ''}>`;
  }).join('');
}

function fix() {
  const { problems, todo } = scanImages();
  const made = [];
  const failed = [];
  for (const f of new Set(todo.flatMap((t) => t.files))) {
    try { made.push(...convert(f)); } catch (e) { failed.push(`${rel(f)}: ${e.message}`); }
  }
  const pages = new Map();
  for (const t of todo) {
    if (t.files.some((f) => FORMATS.some(([ext]) => !existsSync(swapExt(f, ext))))) continue;
    if (!pages.has(t.page)) pages.set(t.page, []);
    pages.get(t.page).push(t);
  }
  for (const [page, items] of pages) {
    let html = read(page);
    // Back to front, so earlier positions stay valid.
    for (const t of items.sort((a, b) => b.index - a.index)) {
      if (t.picture) {
        const inner = html.slice(t.picture.openEnd, t.index).replace(/<source\b[^>]*type\s*=\s*["']image\/(avif|webp)["'][^>]*>\s*/gi, '');
        html = html.slice(0, t.picture.openEnd) + sourcesFor(t.tag) + inner + html.slice(t.index);
      } else {
        html = html.slice(0, t.index) + `<picture>${sourcesFor(t.tag)}${t.tag}</picture>` + html.slice(t.index + t.tag.length);
      }
    }
    writeFileSync(page, html);
  }
  for (const f of made) console.log(`made     ${rel(f)} (${Math.round(statSync(f).size / 1024)} KB)`);
  for (const p of pages.keys()) console.log(`updated  ${rel(p)}`);
  for (const f of failed) console.log(`ERROR    ${f}`);
  const left = scanImages();
  for (const p of left.problems) console.log(`ERROR    ${p}`);
  if (!made.length && !pages.size && !failed.length && !left.problems.length) console.log('All images on the pages are served as AVIF and WebP.');
  return { changed: made.length + pages.size, ok: !failed.length && !left.problems.length && !left.todo.length };
}

const isMain = (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();
if (isMain) {
  if (process.argv.includes('--check')) {
    const { problems, todo } = scanImages();
    for (const t of todo) console.log(`ERROR    ${rel(t.page)}: ${attr(t.tag, 'src')} has no AVIF/WebP version (run: node tools/images.mjs)`);
    for (const p of problems) console.log(`ERROR    ${p}`);
    if (!todo.length && !problems.length) console.log('All images on the pages are served as AVIF and WebP.');
    process.exit(todo.length || problems.length ? 1 : 0);
  }
  const { changed, ok } = fix();
  // 2 = files were made or changed: fine, but they still have to be looked at and committed.
  process.exit(!ok ? 1 : changed ? 2 : 0);
}
