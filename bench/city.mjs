// Measures three ways to draw the city: npm run bench:city [rounds] [slow]
// Builds the page, serves it compressed as a web server would and opens it in the Chrome of this computer.
import http from 'node:http';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import { chromium } from 'playwright';
import { buildCity } from '../src/city/city.ts';
import { buildTiles } from '../src/city/tiles.ts';

const ROUNDS = Number(process.argv[2] ?? 5);
const SLOW = process.argv[3] === 'slow';
const MODES = (process.env.MODES ?? 'entity,merged,tiles').split(',');
const PORT = 18_733;
const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.css': 'text/css', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary' };
const OUT = path.resolve('node_modules/.city-bench');

await build({ logLevel: 'error', build: { outDir: OUT, emptyOutDir: false, target: 'es2022', rolldownOptions: { input: 'bench/city.html' } } });
const city = buildCity();
const plain = new DataView(new ArrayBuffer(city.length * 14));
city.forEach((b, i) => {
  const at = i * 14;
  plain.setInt32(at, Math.round(b.e * 10), true);
  plain.setInt32(at + 4, Math.round(b.n * 10), true);
  plain.setUint16(at + 8, Math.round(b.w * 10), true);
  plain.setUint16(at + 10, Math.round(b.d * 10), true);
  plain.setUint8(at + 12, b.floors);
  plain.setUint8(at + 13, b.use);
});
const zipped = new Map([['/buildings.bin', gzipSync(new Uint8Array(plain.buffer))]]);
for (const [name, file] of buildTiles(city)) zipped.set(`/city/${name}`, gzipSync(file));

let sent = 0;
const { readFile } = await import('node:fs/promises');
const server = http.createServer(async (req, res) => {
  const url = decodeURIComponent((req.url ?? '').split('?')[0]);
  let body = zipped.get(url);
  try {
    if (!body) {
      const file = path.join(OUT, url);
      if (!file.startsWith(OUT)) throw new Error('outside');
      body = gzipSync(await readFile(file));
      zipped.set(url, body);
    }
  } catch {
    return res.writeHead(404).end();
  }
  if (url.startsWith('/city/') || url === '/buildings.bin') sent += body.length;
  res.writeHead(200, { 'content-type': TYPES[path.extname(url)] ?? 'application/octet-stream', 'content-encoding': 'gzip' }).end(body);
}).listen(PORT, '127.0.0.1');

const results = Object.fromEntries(MODES.map((m) => [m, []]));
const pictures = path.join(OUT, 'pictures');
mkdirSync(pictures, { recursive: true });
try {
  for (let round = 0; round < ROUNDS; round++) {
    // The order turns, so that no way always comes first.
    for (let k = 0; k < MODES.length; k++) {
      const mode = MODES[(k + round) % MODES.length];
      sent = 0;
      const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-gpu', '--disable-frame-rate-limit', '--disable-gpu-vsync', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])] });
      try {
        const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
        const broken = new Promise((_, fail) => page.on('pageerror', fail));
        const cdp = await page.context().newCDPSession(page);
        if (SLOW) {
          await cdp.send('Network.enable');
          await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 30, downloadThroughput: 50e6 / 8, uploadThroughput: 10e6 / 8 });
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        }
        await page.goto(`http://127.0.0.1:${PORT}/bench/city.html?m=${mode}`);
        await Promise.race([broken, page.waitForFunction('window.drawn', null, { timeout: 60_000 })]);
        const firstMB = sent / 1e6;
        if (round === 0) await page.screenshot({ path: path.join(pictures, `${mode}.png`) });
        await page.waitForFunction('window.result', null, { timeout: 60_000 });
        const r = await page.evaluate('window.result');
        await cdp.send('HeapProfiler.collectGarbage');
        const heapMB = Math.round((await cdp.send('Runtime.getHeapUsage')).usedSize / 1e6);
        results[mode].push({ ...r, heapMB, firstMB: Number(firstMB.toFixed(1)), allMB: Number((sent / 1e6).toFixed(1)) });
        console.log(mode, JSON.stringify(results[mode].at(-1)));
      } finally {
        await browser.close();
      }
    }
  }
} finally {
  server.close();
}
const median = (list) => list.sort((a, b) => a - b)[list.length >> 1];
console.log(`\nmedian of ${ROUNDS}${SLOW ? ', processor 4 times slower and 50 Mbps' : ''}`);
for (const [mode, list] of Object.entries(results)) {
  console.log(mode, Object.fromEntries(['first', 'full', 'blocked', 'frameP95', 'heapMB', 'firstMB', 'allMB'].map((k) => [k, median(list.map((r) => r[k]))])));
}
