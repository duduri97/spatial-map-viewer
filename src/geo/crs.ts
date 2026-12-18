/**
 * Pure TypeScript coordinate transforms used by the status bar and coordinate search:
 * EPSG:4326 (WGS84) <-> EPSG:3857 (Web Mercator) <-> EPSG:5186 (Korea 2000 / Central Belt 2010).
 * GRS80 Transverse Mercator series, ported from the author's spatial-data-qa engine.
 */

export type SupportedCrs = 'EPSG:4326' | 'EPSG:3857' | 'EPSG:5186';

const GRS80_A = 6378137.0;
const GRS80_F = 1 / 298.257222101;
const GRS80_E2 = 2 * GRS80_F - GRS80_F * GRS80_F;
const GRS80_EP2 = GRS80_E2 / (1 - GRS80_E2);
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/** EPSG:5186 Central Belt 2010: origin 38N 127E, k0 = 1, false easting/northing 200,000 / 600,000. */
const TM_5186 = { lat0Deg: 38.0, lon0Deg: 127.0, k0: 1.0, x0: 200_000.0, y0: 600_000.0 };

function meridionalArc(latRad: number): number {
  const e2 = GRS80_E2;
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  return (
    GRS80_A *
    ((1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * latRad -
      ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * latRad) +
      ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * latRad) -
      ((35 * e6) / 3072) * Math.sin(6 * latRad))
  );
}

function wgs84To5186(lonDeg: number, latDeg: number): [number, number] {
  const p = TM_5186;
  const phi = latDeg * DEG2RAD;
  const lam = lonDeg * DEG2RAD;
  const sinP = Math.sin(phi);
  const cosP = Math.cos(phi);
  const tanP = Math.tan(phi);
  const N = GRS80_A / Math.sqrt(1 - GRS80_E2 * sinP * sinP);
  const T = tanP * tanP;
  const C = GRS80_EP2 * cosP * cosP;
  const A = cosP * (lam - p.lon0Deg * DEG2RAD);
  const M = meridionalArc(phi);
  const M0 = meridionalArc(p.lat0Deg * DEG2RAD);
  const x =
    p.x0 +
    p.k0 * N * (A + ((1 - T + C) * A ** 3) / 6 + ((5 - 18 * T + T * T + 72 * C - 58 * GRS80_EP2) * A ** 5) / 120);
  const y =
    p.y0 +
    p.k0 *
      (M - M0 +
        N * tanP * ((A * A) / 2 + ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 +
          ((61 - 58 * T + T * T + 600 * C - 330 * GRS80_EP2) * A ** 6) / 720));
  return [x, y];
}

function tm5186ToWgs84(x: number, y: number): [number, number] {
  const p = TM_5186;
  const e2 = GRS80_E2;
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const M = meridionalArc(p.lat0Deg * DEG2RAD) + (y - p.y0) / p.k0;
  const mu = M / (GRS80_A * (1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256));
  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 * e1) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const sinP1 = Math.sin(phi1);
  const cosP1 = Math.cos(phi1);
  const tanP1 = Math.tan(phi1);
  const C1 = GRS80_EP2 * cosP1 * cosP1;
  const T1 = tanP1 * tanP1;
  const N1 = GRS80_A / Math.sqrt(1 - e2 * sinP1 * sinP1);
  const R1 = (GRS80_A * (1 - e2)) / (1 - e2 * sinP1 * sinP1) ** 1.5;
  const D = (x - p.x0) / (N1 * p.k0);
  const latRad =
    phi1 -
    ((N1 * tanP1) / R1) *
      ((D * D) / 2 - ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * GRS80_EP2) * D ** 4) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * GRS80_EP2 - 3 * C1 * C1) * D ** 6) / 720);
  const lonRad =
    p.lon0Deg * DEG2RAD +
    (D - ((1 + 2 * T1 + C1) * D ** 3) / 6 +
      ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * GRS80_EP2 + 24 * T1 * T1) * D ** 5) / 120) / cosP1;
  return [lonRad * RAD2DEG, latRad * RAD2DEG];
}

export function transformPoint(x: number, y: number, from: SupportedCrs, to: SupportedCrs): [number, number] {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('좌표는 숫자여야 합니다.');
  if (from === to) return [x, y];
  let lon = x;
  let lat = y;
  if (from === 'EPSG:3857') {
    lon = (x / GRS80_A) * RAD2DEG;
    lat = (2 * Math.atan(Math.exp(y / GRS80_A)) - Math.PI / 2) * RAD2DEG;
  } else if (from === 'EPSG:5186') {
    [lon, lat] = tm5186ToWgs84(x, y);
  }
  if (to === 'EPSG:4326') return [lon, lat];
  if (to === 'EPSG:3857') {
    const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
    return [GRS80_A * lon * DEG2RAD, GRS80_A * Math.log(Math.tan(Math.PI / 4 + (clamped * DEG2RAD) / 2))];
  }
  return wgs84To5186(lon, lat);
}

/**
 * Parses free text such as "125.62, 36.21" or "75900 403000" into WGS84.
 * Values inside the Korean lon/lat box are read as EPSG:4326, otherwise as EPSG:5186.
 */
export function parseCoordinateQuery(text: string): { lon: number; lat: number; crs: SupportedCrs } | null {
  const nums = text.match(/-?\d+(?:\.\d+)?/g);
  if (!nums || nums.length !== 2) return null;
  const a = Number(nums[0]);
  const b = Number(nums[1]);
  if (a >= 124 && a <= 132 && b >= 33 && b <= 39) return { lon: a, lat: b, crs: 'EPSG:4326' };
  if (b >= 124 && b <= 132 && a >= 33 && a <= 39) return { lon: b, lat: a, crs: 'EPSG:4326' };
  if (a > 50_000 && a < 400_000 && b > 300_000 && b < 700_000) {
    const [lon, lat] = transformPoint(a, b, 'EPSG:5186', 'EPSG:4326');
    return { lon, lat, crs: 'EPSG:5186' };
  }
  return null;
}
