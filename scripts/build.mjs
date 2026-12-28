import { readdir, readFile, writeFile, mkdir, rm, copyFile, access, lstat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = path.join(root, 'dist');
const config = JSON.parse(await readFile(path.join(root, 'wrangler.json'), 'utf8'));
const canonical = `https://${config.routes.find(route => route.custom_domain).pattern}/`;
const html = await readFile(path.join(root, 'index.html'), 'utf8');
const sitemap = await readFile(path.join(root, 'sitemap.xml'), 'utf8');
const robots = await readFile(path.join(root, 'robots.txt'), 'utf8');
const canonicalTag = html.match(/<link\b[^>]*rel=["']canonical["'][^>]*>/i)?.[0];
if (!canonicalTag?.includes(canonical)) throw new Error('El canonical no coincide con el dominio configurado.');
if (/name=["'](?:robots|googlebot)["'][^>]*content=["'][^"']*noindex/i.test(html)) throw new Error('La portada contiene noindex.');
const locations = [...sitemap.matchAll(/<loc>\s*([^<]+)\s*<\/loc>/g)].map(match => match[1].trim());
if (!locations.includes(canonical) || locations.some(url => !url.startsWith(canonical))) throw new Error('Revisar las URLs del sitemap.');
if (!robots.includes(`Sitemap: ${canonical}sitemap.xml`)) throw new Error('robots.txt no apunta al sitemap esperado.');
for (const match of html.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)) {
  const reference = match[1];
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(reference)) continue;
  const local = decodeURIComponent(reference.split(/[?#]/)[0]).replace(/^\//, '');
  if (!local) continue;
  const resolved = path.resolve(root, local);
  if (!resolved.startsWith(root)) throw new Error(`Referencia fuera del proyecto: ${local}`);
  await access(resolved).catch(() => { throw new Error(`Falta un archivo enlazado: ${local}`); });
}

// Copy only public web formats. Never publish build scripts, dependencies or hidden files.
const excluded = new Set(['node_modules', 'dist', 'scripts', 'docs']);
const extensions = new Set(['.html', '.css', '.js', '.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif', '.svg', '.ico', '.xml', '.txt', '.webmanifest', '.woff', '.woff2', '.ttf', '.pdf', '.mp4', '.webm']);
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
let copied = 0;
async function copyPublic(directory = '') {
  for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
    if (entry.name.startsWith('.') || excluded.has(entry.name)) continue;
    const relative = path.join(directory, entry.name);
    if (!directory && ['worker.js', 'landing-html.zip', 'release-notes.md'].includes(entry.name)) continue;
    const source = path.join(root, relative);
    if ((await lstat(source)).isSymbolicLink()) throw new Error(`No se publican enlaces simbólicos: ${relative}`);
    if (entry.isDirectory()) { await copyPublic(relative); continue; }
    if (!extensions.has(path.extname(entry.name).toLowerCase())) continue;
    const target = path.join(out, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(source, target);
    copied++;
  }
}
await copyPublic();
const sha = process.env.WORKERS_CI_COMMIT_SHA || process.env.GITHUB_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
if (!/^[a-f\d]{40}$/.test(sha)) throw new Error('No se pudo identificar el commit de esta publicación.');
const files = {};
for (const file of ['index.html', 'sitemap.xml', 'robots.txt']) {
  const original = await readFile(path.join(root, file));
  const published = await readFile(path.join(out, file));
  if (!original.equals(published)) throw new Error(`El build modificó ${file}.`);
  files[file] = createHash('sha256').update(published).digest('hex');
}
await writeFile(path.join(out, 'deployment.json'), JSON.stringify({ commit: sha, files }, null, 2) + '\n');
console.log(`${copied} archivos preparados en dist/. HTML, sitemap y robots conservados sin modificaciones.`);