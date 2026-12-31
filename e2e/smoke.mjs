// Headless smoke test against `vite preview`: 2D search/select, 2D -> 3D -> 2D round trip,
// year timeline, mobile layout, no page errors and no Cesium ion / map-vendor requests.
import { chromium } from 'playwright';
import { BUILDING_COUNT, USES, buildCity } from '../src/city/city.ts';

const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:4173';
// Measured 67 files and 12.1 MB (about a quarter of that compressed), plus some room.
const MAX_FIRST_FILES = 85;
const MAX_FIRST_BYTES = 15_000_000;
const FORBIDDEN = /cesium\.com|ion\.cesium|virtualearth|bing\.com|mapbox/i;

const browser = await chromium.launch({
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
/**
 * Returns the 2D view once it has stopped changing: three equal reads 300 ms apart (an animation that has
 * not started its first frame yet can look still for one interval).
 */
async function settledView(page) {
  let last = '';
  let same = 0;
  for (let i = 0; i < 40; i++) {
    const now = JSON.stringify(await page.evaluate(() => window.__mapViewer.view));
    same = now === last ? same + 1 : 0;
    if (same >= 2) return JSON.parse(now);
    last = now;
    await page.waitForTimeout(300);
  }
  return JSON.parse(last);
}

const fail = (msg) => {
  throw new Error(msg);
};

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  const external = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('request', (req) => {
    if (FORBIDDEN.test(req.url())) external.push(req.url());
  });

  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__mapViewer && window.__mapViewer.mode === '2d');
  const visible = await page.evaluate(() => window.__mapViewer.visibleLayers);
  if (!visible.includes('building')) fail(`building layer should start visible, got ${visible}`);
  console.log('PASS 2D viewer boots with default layers:', visible.join(', '));

  // Unified search -> place card.
  await page.fill('#search-input', '0012');
  await page.waitForSelector('#search-results li[data-hit]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.place-name:has-text("샘플 건물 0012")');
  console.log('PASS search "0012" opens the building card');

  // Quick chip toggles a layer.
  await page.click('[data-chip="cctv"]');
  await page.waitForFunction(() => window.__mapViewer.visibleLayers.includes('cctv'));
  console.log('PASS quick chip turns the CCTV layer on');

  // 2D -> 3D -> 2D keeps the centre. Wait for the search fly-to animation to settle first.
  const before = await settledView(page);
  await page.click('[data-mode="3d"]');
  await page.waitForFunction(() => window.__mapViewer.mode === '3d' && window.__mapViewer.viewer3d, null, { timeout: 60_000 });
  await page.waitForSelector('.timeline .tl-range');
  console.log('PASS 3D mode opens (Cesium, no ion token)');

  await page.evaluate(() => {
    const r = document.querySelector('.tl-range');
    r.value = '2021';
    r.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(() => window.__mapViewer.year === 2021);
  await page.waitForSelector('.tl-top strong:has-text("2021년까지 준공")');
  console.log('PASS year timeline filters buildings to 2021');

  await page.click('[data-mode="2d"]');
  await page.waitForFunction(() => window.__mapViewer.mode === '2d');
  const after = await page.evaluate(() => window.__mapViewer.view);
  const driftM = Math.hypot((after.lat - before.lat) * 110_574, (after.lon - before.lon) * 89_800);
  if (driftM > 1) fail(`2D -> 3D -> 2D moved the centre by ${driftM.toFixed(2)} m`);
  console.log(`PASS 2D -> 3D -> 2D centre drift ${driftM.toFixed(4)} m`);

  // Replay of the recorded requests: opens from the link, runs, explains one request, switches and closes.
  await page.goto(`${BASE}/?m=replay#m=3d&r=pool`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.dock.replay .rp-switch', { timeout: 60_000 });
  await page.waitForFunction(() => window.__mapViewer.replay?.t > 200, null, { timeout: 60_000 });
  const numbers = () => page.locator('.rp-switch b').allTextContents();
  const pool = await numbers();
  await page.click('[data-action="replay-look"]');
  await page.waitForSelector('#call-card:not([hidden]) .cc-bar');
  await page.waitForFunction(() => !window.__mapViewer.replay.playing && window.__mapViewer.replay.selected >= 0);
  await page.click('[data-replay-version="after"]');
  await page.waitForSelector('[data-replay-version="after"][aria-checked="true"]');
  console.log(`PASS replay of the pool recording: ${pool.join(' -> ')}`);
  await page.click('.chip[data-replay="day"]');
  await page.waitForSelector('.chip[data-replay="day"][aria-pressed="true"]');
  const day = await numbers();
  if (day.join() !== '400건,200건') fail(`the day recording should let 400, then 200 through, got ${day}`);
  await page.click('[data-action="replay-close"]');
  await page.waitForSelector('.timeline .tl-range');
  console.log(`PASS replay of the day recording: ${day.join(' -> ')}, closed`);

  // The city of 100,000 buildings: nothing is loaded before the button, little for the first look, a click tells the truth.
  const cityFiles = [];
  let cityBytes = 0;
  page.on('response', async (res) => {
    if (!new URL(res.url()).pathname.includes('/city/')) return;
    cityFiles.push(res.url());
    cityBytes += Number(res.headers()['content-length'] ?? (await res.body().catch(() => '')).length);
  });
  await page.waitForTimeout(500);
  if (cityFiles.length) fail('the city must not be loaded before its button is pressed');
  await page.click('.chip.city');
  await page.waitForFunction(() => window.__mapViewer.city?.ready, null, { timeout: 60_000 });
  const total = await page.textContent('.tl-top span');
  if (!total.startsWith(`${BUILDING_COUNT.toLocaleString('ko-KR')}동`)) fail(`the city should count every building, got ${total}`);
  if (cityFiles.length > MAX_FIRST_FILES || cityBytes > MAX_FIRST_BYTES) fail(`first look of the city: ${cityFiles.length} files, ${cityBytes} bytes`);
  console.log(`PASS city of ${total}, first look ${cityFiles.length} files, ${(cityBytes / 1e6).toFixed(1)} MB before compression`);
  for (const [x, y] of [[720, 450], [720, 400], [720, 350], [660, 450], [780, 450]]) {
    await page.mouse.click(x, y);
    // From far away the first click only flies closer.
    await page.waitForTimeout(1_500);
    if (await page.locator('.place-name').count()) break;
  }
  const chosen = Number((await page.textContent('.kv:last-child dd')).replace('CITY-', '')) - 1;
  const real = buildCity()[chosen];
  const card = (await page.textContent('.kvs')).replace(/\s+/g, '');
  for (const text of [`용도${USES[real.use]}`, `지상층수${real.floors}`, `준공연도${real.year}`]) if (!card.includes(text)) fail(`building ${chosen}: "${card}" lacks "${text}"`);
  console.log(`PASS a click shows building ${chosen + 1} as it was made`);
  await page.click('[data-action="city-close"]');
  await page.waitForFunction(() => !window.__mapViewer.city && /동/.test(document.querySelector('.tl-top span').textContent));
  console.log('PASS city closed, sample city back');

  // Mobile: no horizontal overflow, bottom sheet opens.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${BASE}/?m=mobile`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__mapViewer && window.__mapViewer.mode === '2d');
  await page.click('[data-open="layers"]');
  await page.waitForSelector('#sheet:not([hidden])');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  if (overflow) fail('horizontal overflow at 375px');
  console.log('PASS 375px layout without horizontal overflow');

  if (external.length) fail(`unexpected vendor requests: ${external.slice(0, 3).join(', ')}`);
  if (pageErrors.length) fail(`page errors: ${pageErrors.join(' | ')}`);
  console.log('PASS 0 page errors, 0 Cesium ion / vendor requests');
} finally {
  await browser.close();
}
