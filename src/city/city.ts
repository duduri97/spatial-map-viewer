/**
 * A made-up round city of exactly 100,000 buildings on its own island, the same on every run.
 * East and north are metres from the middle of the city. Nothing here comes from real buildings.
 */
import { YEAR_MAX, YEAR_MIN, mulberry32, type BuildingUse } from '../geo/sampleData.ts';

export const CITY_ORIGIN = { lon: 125.3, lat: 36.05 };
export const BUILDING_COUNT = 100_000;
export const FLOOR_M = 3.3;
export const USES: BuildingUse[] = ['주거', '상업', '업무', '공공'];
/** Four by four lots and the street around them. */
export const LOT_M = 36;
export const BLOCK_M = 160;
/** The island ends here at the latest. */
export const CITY_RADIUS_M = 9_100;
const FIRST_YEAR = 1985;

export interface Building {
  id: number;
  /** South-west corner, width to the east and depth to the north. */
  e: number;
  n: number;
  w: number;
  d: number;
  floors: number;
  use: number;
  year: number;
}

const CENTRES = [
  { e: 300, n: 700, floors: 34, r: 900 },
  { e: 3_900, n: -2_900, floors: 24, r: 700 },
  { e: -4_300, n: 2_600, floors: 20, r: 650 },
  { e: -2_600, n: -4_300, floors: 14, r: 800 },
];
export const PARKS = [
  { e: -1_500, n: 2_300, re: 900, rn: 600 },
  { e: 2_600, n: 3_600, re: 700, rn: 800 },
  { e: 5_600, n: 300, re: 500, rn: 700 },
  { e: -5_600, n: -1_900, re: 650, rn: 450 },
  { e: 600, n: -4_900, re: 800, rn: 420 },
];
export const RIVER_HALF_M = 210;
export const riverNorth = (e: number) => 1_300 * Math.sin(e / 3_300) - 1_300;
/** Distance from the middle to the end of the built-up area in this direction. */
export const edge = (angle: number) => 8_300 * (1 + 0.05 * Math.sin(3 * angle) + 0.03 * Math.sin(5 * angle + 1));

export function isLand(e: number, n: number): boolean {
  if (Math.hypot(e, n) > edge(Math.atan2(n, e)) || Math.abs(n - riverNorth(e)) < RIVER_HALF_M + 60) return false;
  return PARKS.every((p) => ((e - p.e) / p.re) ** 2 + ((n - p.n) / p.rn) ** 2 > 1);
}

const metre = (v: number) => Math.round(v * 10) / 10;

export function buildCity(count = BUILDING_COUNT, seed = 20261231): Building[] {
  const rnd = mulberry32(seed);
  const lots: { e: number; n: number; order: number }[] = [];
  const blocks = Math.ceil(CITY_RADIUS_M / BLOCK_M);
  for (let by = -blocks; by < blocks; by++) {
    for (let bx = -blocks; bx < blocks; bx++) {
      for (let i = 0; i < 16; i++) {
        const e = bx * BLOCK_M + 8 + (i % 4) * LOT_M;
        const n = by * BLOCK_M + 8 + (i >> 2) * LOT_M;
        if (isLand(e + LOT_M / 2, n + LOT_M / 2)) lots.push({ e, n, order: rnd() });
      }
    }
  }
  if (lots.length < count) throw new Error(`only ${lots.length} lots for ${count} buildings`);
  // Some lots stay empty, picked at random, so that the number of buildings is exact.
  const last = lots.map((l) => l.order).sort((a, b) => a - b)[count - 1];
  return lots
    .filter((l) => l.order <= last)
    .map(({ e, n }, id) => {
      let around = 4;
      for (const c of CENTRES) around += c.floors * Math.exp(-((e - c.e) ** 2 + (n - c.n) ** 2) / (2 * c.r * c.r));
      const floors = Math.min(60, Math.max(1, Math.round(around * (0.45 + 1.3 * rnd() * rnd()))));
      const w = metre(15 + rnd() * 17);
      const d = metre(15 + rnd() * 17);
      const kind = rnd();
      const use = around > 12 ? (kind < 0.25 ? 0 : kind < 0.5 ? 1 : kind < 0.95 ? 2 : 3) : kind < 0.72 ? 0 : kind < 0.87 ? 1 : kind < 0.95 ? 2 : 3;
      const year = rnd() < 0.72 ? FIRST_YEAR + Math.floor(rnd() * (YEAR_MIN - FIRST_YEAR)) : YEAR_MIN + Math.floor(rnd() * (YEAR_MAX - YEAR_MIN + 1));
      return { id, e: metre(e + rnd() * (LOT_M - w)), n: metre(n + rnd() * (LOT_M - d)), w, d, floors, use, year };
    });
}

/** How many buildings were finished in each year of the time bar. Everything older counts for the year before it. */
export function countByYear(city: Building[]): Record<number, number> {
  const years: Record<number, number> = {};
  for (let y = YEAR_MIN - 1; y <= YEAR_MAX; y++) years[y] = 0;
  for (const b of city) years[Math.max(YEAR_MIN - 1, b.year)]++;
  return years;
}
