import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const config = JSON.parse(await readFile(new URL('../wrangler.json', import.meta.url), 'utf8'));
const origin = `https://${config.routes.find(route => route.custom_domain).pattern}/`;
const expected = process.env.GITHUB_SHA;
if (!/^[a-f\d]{40}$/.test(expected || '')) throw new Error('Falta GITHUB_SHA.');
const expectedFiles = {};
for (const file of ['index.html', 'sitemap.xml', 'robots.txt']) {
  expectedFiles[file] = createHash('sha256').update(await readFile(new URL(`../dist/${file}`, import.meta.url))).digest('hex');
}
async function get(relative) {
  const url = new URL(relative, origin);
  url.searchParams.set('verify', `${expected}-${Date.now()}`);
  const response = await fetch(url, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`${relative}: HTTP ${response.status}`);
  return response;
}
for (let attempt = 1; attempt <= 60; attempt++) {
  try {
    const metadata = await (await get('deployment.json')).json();
    if (metadata.commit !== expected) throw new Error('Cloudflare todavía sirve otro commit.');
    for (const [file, hash] of Object.entries(expectedFiles)) {
      const response = await get(file === 'index.html' ? '' : file);
      const actual = createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex');
      if (actual !== hash || metadata.files?.[file] !== hash) throw new Error(`${file} todavía no coincide con el commit.`);
    }
    console.log(`Publicación comprobada: ${origin} — ${expected}`);
    process.exit(0);
  } catch (error) {
    console.log(`Comprobación ${attempt}/60: ${error.message}`);
  }
  if (attempt < 60) await new Promise(resolve => setTimeout(resolve, 10000));
}
throw new Error('No se confirmó la publicación en Cloudflare. Revisá Builds/Deployments; no se creará una release de una versión sin verificar.');