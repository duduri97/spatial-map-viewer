/**
 * Synthetic sample data for the demo. Every feature here is generated from a fixed seed:
 * no real administrative boundaries, building registers, imagery or terrain are used.
 * Layout: a 3 x 3 grid of fictional districts (1.2 km each), each split into 2 x 2 neighbourhoods,
 * a road grid along the boundaries, generated building footprints with floors / use / built year,
 * point facilities and a hill area used by the sample 3D terrain.
 */

export type Position = [number, number];
export interface Feature<P = Record<string, unknown>> {
  type: 'Feature';
  id: string;
  geometry:
    | { type: 'Point'; coordinates: Position }
    | { type: 'LineString'; coordinates: Position[] }
    | { type: 'Polygon'; coordinates: Position[][] };
  properties: P;
}
export interface FeatureCollection<P = Record<string, unknown>> {
  type: 'FeatureCollection';
  features: Feature<P>[];
}

export interface BuildingProps {
  kind: 'building';
  name: string;
  use: BuildingUse;
  floors: number;
  heightM: number;
  builtYear: number;
  gu: string;
  dong: string;
}
export type BuildingUse = '주거' | '상업' | '업무' | '공공';

export interface SampleData {
  gu: FeatureCollection;
  dong: FeatureCollection;
  roadMajor: FeatureCollection;
  roadMinor: FeatureCollection;
  building: FeatureCollection<BuildingProps>;
  cctv: FeatureCollection;
  hydrant: FeatureCollection;
  busStop: FeatureCollection;
  park: FeatureCollection;
  land: FeatureCollection;
  places: Place[];
}
export interface Place {
  name: string;
  kind: string;
  lon: number;
  lat: number;
}

/**
 * Sample area origin (south-west corner). Deliberately placed on open sea in the Yellow Sea
 * (inside the EPSG:5186 central belt) so no real place, street or label sits under the fictional city.
 */
export const ORIGIN: Position = [125.6, 36.2];
export const GU_SIZE_M = 1200;
export const DONG_SIZE_M = 600;
export const GRID = 3;
export const AREA_SIZE_M = GU_SIZE_M * GRID;
export const CITY_NAME = '샘플시';
export const GU_NAMES = ['가람구', '나래구', '다온구', '라온구', '마루구', '바름구', '새솔구', '아라구', '자람구'];
/** District index (row-major from south-west) kept free of buildings and used for the sample hills. */
export const HILL_GU_INDEX = 8;
export const YEAR_MIN = 2019;
export const YEAR_MAX = 2025;

const M_PER_DEG_LAT = 110_574;
const M_PER_DEG_LON = 111_320 * Math.cos((ORIGIN[1] * Math.PI) / 180);

export function toLonLat(eastM: number, northM: number): Position {
  return [
    Number((ORIGIN[0] + eastM / M_PER_DEG_LON).toFixed(7)),
    Number((ORIGIN[1] + northM / M_PER_DEG_LAT).toFixed(7)),
  ];
}
export function toLocal(lon: number, lat: number): [number, number] {
  return [(lon - ORIGIN[0]) * M_PER_DEG_LON, (lat - ORIGIN[1]) * M_PER_DEG_LAT];
}

/** Deterministic PRNG (mulberry32) so the sample is identical on every load and in tests. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rect(e0: number, n0: number, e1: number, n1: number): Position[][] {
  return [[toLonLat(e0, n0), toLonLat(e1, n0), toLonLat(e1, n1), toLonLat(e0, n1), toLonLat(e0, n0)]];
}
function guName(index: number): string {
  return GU_NAMES[index];
}
function dongName(guIndex: number, dongIndex: number): string {
  return `${GU_NAMES[guIndex].slice(0, 2)}${dongIndex + 1}동`;
}

/** Returns the fictional district / neighbourhood containing a point, or null outside the sample area. */
export function locate(lon: number, lat: number): { gu: string; dong: string } | null {
  const [e, n] = toLocal(lon, lat);
  if (e < 0 || n < 0 || e >= AREA_SIZE_M || n >= AREA_SIZE_M) return null;
  const gx = Math.floor(e / GU_SIZE_M);
  const gy = Math.floor(n / GU_SIZE_M);
  const guIndex = gy * GRID + gx;
  const dx = Math.floor((e - gx * GU_SIZE_M) / DONG_SIZE_M);
  const dy = Math.floor((n - gy * GU_SIZE_M) / DONG_SIZE_M);
  return { gu: guName(guIndex), dong: dongName(guIndex, dy * 2 + dx) };
}

/** Edge band (metres) over which the sample terrain falls to sea level outside the sample area. */
export const TERRAIN_FADE_M = 400;
/** Land reaches this far (on average) past the district grid before the generated coastline. */
export const COAST_MARGIN_M = 760;

/** Sample terrain: two smooth hills inside the hill district plus a gentle slope (metres), 0 far outside the area. */
export function sampleTerrainHeight(lon: number, lat: number): number {
  const [e, n] = toLocal(lon, lat);
  const hills = [
    { e: 3000, n: 3000, h: 140, r: 380 },
    { e: 2650, n: 2700, h: 85, r: 260 },
  ];
  let h = 6 + 0.0022 * (e + n);
  for (const hill of hills) {
    const d2 = (e - hill.e) ** 2 + (n - hill.n) ** 2;
    h += hill.h * Math.exp(-d2 / (2 * hill.r * hill.r));
  }
  const outside = Math.max(0, -e, e - AREA_SIZE_M, -n, n - AREA_SIZE_M);
  const fade = outside >= TERRAIN_FADE_M ? 0 : 0.5 + 0.5 * Math.cos((Math.PI * outside) / TERRAIN_FADE_M);
  return Math.max(0, h * fade);
}

const USES: BuildingUse[] = ['주거', '주거', '주거', '상업', '업무', '공공'];

export function buildSampleData(seed = 20261218): SampleData {
  const rnd = mulberry32(seed);
  const gu: Feature[] = [];
  const dong: Feature[] = [];
  const park: Feature[] = [];
  const building: Feature<BuildingProps>[] = [];
  const places: Place[] = [];

  for (let gy = 0; gy < GRID; gy++) {
    for (let gx = 0; gx < GRID; gx++) {
      const gi = gy * GRID + gx;
      const e0 = gx * GU_SIZE_M;
      const n0 = gy * GU_SIZE_M;
      gu.push({
        type: 'Feature',
        id: `GU-${gi + 1}`,
        geometry: { type: 'Polygon', coordinates: rect(e0, n0, e0 + GU_SIZE_M, n0 + GU_SIZE_M) },
        properties: { kind: 'gu', name: guName(gi), city: CITY_NAME, areaKm2: (GU_SIZE_M / 1000) ** 2 },
      });
      const center = toLonLat(e0 + GU_SIZE_M / 2, n0 + GU_SIZE_M / 2);
      places.push({ name: `${guName(gi)} 중심`, kind: '행정구역', lon: center[0], lat: center[1] });

      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const di = dy * 2 + dx;
          const de0 = e0 + dx * DONG_SIZE_M;
          const dn0 = n0 + dy * DONG_SIZE_M;
          const name = dongName(gi, di);
          dong.push({
            type: 'Feature',
            id: `DONG-${gi + 1}-${di + 1}`,
            geometry: { type: 'Polygon', coordinates: rect(de0, dn0, de0 + DONG_SIZE_M, dn0 + DONG_SIZE_M) },
            properties: { kind: 'dong', name, gu: guName(gi), city: CITY_NAME },
          });
          const dc = toLonLat(de0 + DONG_SIZE_M / 2, dn0 + DONG_SIZE_M / 2);
          places.push({ name, kind: '행정구역', lon: dc[0], lat: dc[1] });

          if (gi === HILL_GU_INDEX) continue;
          // 5 x 5 building slots per neighbourhood, inset from the road corridors.
          for (let sy = 0; sy < 5; sy++) {
            for (let sx = 0; sx < 5; sx++) {
              if (rnd() < 0.42) continue;
              const slot = 104;
              const se = de0 + 40 + sx * slot;
              const sn = dn0 + 40 + sy * slot;
              const w = 22 + rnd() * 52;
              const h = 18 + rnd() * 48;
              const use = USES[Math.floor(rnd() * USES.length)];
              const floors =
                use === '업무' ? 8 + Math.floor(rnd() * 22) : use === '상업' ? 3 + Math.floor(rnd() * 10) : 2 + Math.floor(rnd() * 18);
              // Mostly older stock, with a steady trickle of new buildings in each sample year.
              const builtYear = rnd() < 0.72 ? 1985 + Math.floor(rnd() * 34) : YEAR_MIN + Math.floor(rnd() * (YEAR_MAX - YEAR_MIN + 1));
              const no = String(building.length + 1).padStart(4, '0');
              building.push({
                type: 'Feature',
                id: `BLD-${no}`,
                geometry: { type: 'Polygon', coordinates: rect(se, sn, se + w, sn + h) },
                properties: {
                  kind: 'building',
                  name: `샘플 건물 ${no}`,
                  use,
                  floors,
                  heightM: Number((floors * 3.3).toFixed(1)),
                  builtYear,
                  gu: guName(gi),
                  dong: name,
                },
              });
            }
          }
        }
      }
    }
  }

  // Parks: the whole hill district plus one pocket park in two other districts.
  const hx = (HILL_GU_INDEX % GRID) * GU_SIZE_M;
  const hy = Math.floor(HILL_GU_INDEX / GRID) * GU_SIZE_M;
  park.push({
    type: 'Feature',
    id: 'PARK-1',
    geometry: { type: 'Polygon', coordinates: rect(hx + 30, hy + 30, hx + GU_SIZE_M - 30, hy + GU_SIZE_M - 30) },
    properties: { kind: 'park', name: '샘플산 근린공원', areaM2: (GU_SIZE_M - 60) ** 2 },
  });
  for (const [i, e, n] of [[2, 1500, 300], [3, 300, 1500]] as const) {
    park.push({
      type: 'Feature',
      id: `PARK-${i}`,
      geometry: { type: 'Polygon', coordinates: rect(e, n, e + 160, n + 120) },
      properties: { kind: 'park', name: `샘플 소공원 ${i - 1}`, areaM2: 160 * 120 },
    });
  }
  const hillTop = toLonLat(3000, 3000);
  places.push({ name: '샘플산 정상', kind: '지형', lon: hillTop[0], lat: hillTop[1] });

  // Road grid: major roads on district lines, minor roads on neighbourhood lines.
  const roadMajor: Feature[] = [];
  const roadMinor: Feature[] = [];
  for (let k = 0; k <= GRID * 2; k++) {
    const pos = k * DONG_SIZE_M;
    const major = k % 2 === 0;
    const target = major ? roadMajor : roadMinor;
    const props = (axis: string) => ({
      kind: 'road',
      name: `${major ? '샘플대로' : '샘플로'} ${axis}${k + 1}`,
      roadClass: major ? '대로' : '중로',
      widthM: major ? 30 : 15,
    });
    target.push({
      type: 'Feature',
      id: `ROAD-EW-${k + 1}`,
      geometry: { type: 'LineString', coordinates: [toLonLat(0, pos), toLonLat(AREA_SIZE_M, pos)] },
      properties: props('동서'),
    });
    target.push({
      type: 'Feature',
      id: `ROAD-NS-${k + 1}`,
      geometry: { type: 'LineString', coordinates: [toLonLat(pos, 0), toLonLat(pos, AREA_SIZE_M)] },
      properties: props('남북'),
    });
  }

  // Facilities.
  const cctv: Feature[] = [];
  const hydrant: Feature[] = [];
  const busStop: Feature[] = [];
  for (let i = 0; i <= GRID * 2; i++) {
    for (let j = 0; j <= GRID * 2; j++) {
      if (rnd() < 0.45) continue;
      const no = String(cctv.length + 1).padStart(3, '0');
      cctv.push({
        type: 'Feature',
        id: `CCTV-${no}`,
        geometry: { type: 'Point', coordinates: toLonLat(i * DONG_SIZE_M + 8, j * DONG_SIZE_M + 8) },
        properties: { kind: 'cctv', name: `샘플 CCTV ${no}`, purpose: rnd() < 0.5 ? '방범' : '교통', installedYear: 2012 + Math.floor(rnd() * 13) },
      });
    }
  }
  for (let i = 0; i < 70; i++) {
    const alongNs = rnd() < 0.5;
    const line = Math.floor(rnd() * (GRID * 2 + 1)) * DONG_SIZE_M;
    const t = 30 + rnd() * (AREA_SIZE_M - 60);
    const no = String(i + 1).padStart(3, '0');
    hydrant.push({
      type: 'Feature',
      id: `HYD-${no}`,
      geometry: { type: 'Point', coordinates: alongNs ? toLonLat(line + 12, t) : toLonLat(t, line + 12) },
      properties: { kind: 'hydrant', name: `샘플 소화전 ${no}`, type: rnd() < 0.7 ? '지상식' : '지하식' },
    });
  }
  for (let k = 0; k <= GRID; k++) {
    for (let t = 300; t < AREA_SIZE_M; t += 600) {
      const pos = k * GU_SIZE_M;
      for (const [e, n, dir] of [[pos + 18, t, '남북'], [t, pos + 18, '동서']] as const) {
        const no = String(busStop.length + 1).padStart(3, '0');
        busStop.push({
          type: 'Feature',
          id: `BUS-${no}`,
          geometry: { type: 'Point', coordinates: toLonLat(e, n) },
          properties: { kind: 'busStop', name: `샘플 정류장 ${no}`, road: `샘플대로 ${dir}${k * 2 + 1}` },
        });
        if (busStop.length % 6 === 1) places.push({ name: `샘플 정류장 ${no}`, kind: '정류장', lon: toLonLat(e, n)[0], lat: toLonLat(e, n)[1] });
      }
    }
  }

  const fc = <P,>(features: Feature<P>[]): FeatureCollection<P> => ({ type: 'FeatureCollection', features });
  return {
    gu: fc(gu),
    dong: fc(dong),
    roadMajor: fc(roadMajor),
    roadMinor: fc(roadMinor),
    building: fc(building),
    cctv: fc(cctv),
    hydrant: fc(hydrant),
    busStop: fc(busStop),
    park: fc(park),
    land: fc([buildLand()]),
    places,
  };
}

/** Coastline radius (metres from the area centre) for an angle: a rounded square with gentle bays. */
export function coastRadius(theta: number): number {
  const p = 6;
  const base = (AREA_SIZE_M / 2 + COAST_MARGIN_M) / (Math.abs(Math.cos(theta)) ** p + Math.abs(Math.sin(theta)) ** p) ** (1 / p);
  return base + 90 * Math.sin(3 * theta + 1) + 60 * Math.sin(7 * theta + 2) + 30 * Math.sin(13 * theta);
}

/** The fictional island the city sits on, used as the default background. */
function buildLand(): Feature {
  const c = AREA_SIZE_M / 2;
  const ring: Position[] = [];
  const steps = 144;
  for (let i = 0; i < steps; i++) {
    const theta = (i / steps) * Math.PI * 2;
    const r = coastRadius(theta);
    ring.push(toLonLat(c + r * Math.cos(theta), c + r * Math.sin(theta)));
  }
  ring.push(ring[0]);
  return { type: 'Feature', id: 'LAND-1', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { kind: 'land', name: `${CITY_NAME} 본섬` } };
}

/** Area centre used as the default view. */
export const SAMPLE_CENTER: Position = toLonLat(AREA_SIZE_M / 2, AREA_SIZE_M / 2);
