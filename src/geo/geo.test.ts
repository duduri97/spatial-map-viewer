import { describe, expect, it } from 'vitest';
import { parseCoordinateQuery, transformPoint } from './crs';
import { cameraToView, normalizeAngle, resolutionForScale, scaleDenominator, viewToCamera } from './cameraMath';
import { formatArea, formatLength, formatScale, parseScale } from './format';
import {
  AREA_SIZE_M,
  TERRAIN_FADE_M,
  coastRadius,
  HILL_GU_INDEX,
  GU_NAMES,
  SAMPLE_CENTER,
  YEAR_MAX,
  YEAR_MIN,
  buildSampleData,
  locate,
  sampleTerrainHeight,
  toLonLat,
  toLocal,
} from './sampleData';

describe('crs', () => {
  it('maps the EPSG:5186 false origin back to 127E 38N', () => {
    const [lon, lat] = transformPoint(200_000, 600_000, 'EPSG:5186', 'EPSG:4326');
    expect(lon).toBeCloseTo(127, 8);
    expect(lat).toBeCloseTo(38, 8);
  });

  it('round-trips WGS84 -> 5186 -> WGS84 within 1e-7 degree', () => {
    for (const [lon, lat] of [[126.978, 37.5665], [129.07, 35.18], [126.53, 33.5]]) {
      const [x, y] = transformPoint(lon, lat, 'EPSG:4326', 'EPSG:5186');
      const [lon2, lat2] = transformPoint(x, y, 'EPSG:5186', 'EPSG:4326');
      expect(lon2).toBeCloseTo(lon, 7);
      expect(lat2).toBeCloseTo(lat, 7);
    }
  });

  it('matches an independent meridian-arc integration on the central meridian', () => {
    // On 127E, x = 200000 and y = 600000 - (GRS80 meridian arc from 37N to 38N).
    // Integrate the meridian radius of curvature numerically (Simpson, 2000 steps) as an independent reference.
    const a = 6378137;
    const f = 1 / 298.257222101;
    const e2 = 2 * f - f * f;
    const radius = (phi: number) => (a * (1 - e2)) / (1 - e2 * Math.sin(phi) ** 2) ** 1.5;
    const p0 = (37 * Math.PI) / 180;
    const p1 = (38 * Math.PI) / 180;
    const n = 2000;
    const h = (p1 - p0) / n;
    let sum = radius(p0) + radius(p1);
    for (let i = 1; i < n; i++) sum += radius(p0 + i * h) * (i % 2 ? 4 : 2);
    const arc = (sum * h) / 3;
    const [x, y] = transformPoint(127, 37, 'EPSG:4326', 'EPSG:5186');
    expect(x).toBeCloseTo(200_000, 3);
    expect(Math.abs(y - (600_000 - arc))).toBeLessThan(0.01);
  });

  it('round-trips Web Mercator', () => {
    const [x, y] = transformPoint(126.978, 37.5665, 'EPSG:4326', 'EPSG:3857');
    const [lon, lat] = transformPoint(x, y, 'EPSG:3857', 'EPSG:4326');
    expect(lon).toBeCloseTo(126.978, 9);
    expect(lat).toBeCloseTo(37.5665, 9);
  });

  it('rejects non-numeric input', () => {
    expect(() => transformPoint(Number.NaN, 1, 'EPSG:4326', 'EPSG:3857')).toThrow();
  });

  it('parses lon/lat in either order and 5186 metres', () => {
    expect(parseCoordinateQuery('126.97, 37.55')).toMatchObject({ lon: 126.97, lat: 37.55, crs: 'EPSG:4326' });
    expect(parseCoordinateQuery('37.55 126.97')).toMatchObject({ lon: 126.97, lat: 37.55, crs: 'EPSG:4326' });
    const p = parseCoordinateQuery('200000 600000');
    expect(p?.crs).toBe('EPSG:5186');
    expect(p?.lon).toBeCloseTo(127, 6);
    expect(parseCoordinateQuery('샘플')).toBeNull();
    expect(parseCoordinateQuery('1 2 3')).toBeNull();
  });
});

describe('sample data', () => {
  const data = buildSampleData();

  it('is deterministic for the same seed', () => {
    expect(JSON.stringify(buildSampleData())).toBe(JSON.stringify(data));
    expect(JSON.stringify(buildSampleData(1))).not.toBe(JSON.stringify(data));
  });

  it('has 9 districts, 36 neighbourhoods and a road grid', () => {
    expect(data.gu.features).toHaveLength(9);
    expect(data.dong.features).toHaveLength(36);
    expect(data.roadMajor.features).toHaveLength(8);
    expect(data.roadMinor.features).toHaveLength(6);
    expect(data.gu.features.map((f) => f.properties.name)).toEqual(GU_NAMES);
  });

  it('generates buildings with valid attributes and none in the hill district', () => {
    const b = data.building.features;
    expect(b.length).toBeGreaterThan(400);
    expect(new Set(b.map((f) => f.id)).size).toBe(b.length);
    for (const f of b) {
      expect(f.properties.floors).toBeGreaterThanOrEqual(2);
      expect(f.properties.heightM).toBeCloseTo(f.properties.floors * 3.3, 1);
      expect(f.properties.gu).not.toBe(GU_NAMES[HILL_GU_INDEX]);
      expect(f.properties.builtYear).toBeLessThanOrEqual(YEAR_MAX);
    }
    for (let y = YEAR_MIN; y <= YEAR_MAX; y++) {
      expect(b.some((f) => f.properties.builtYear === y)).toBe(true);
    }
  });

  it('places every building inside the district it is labelled with', () => {
    for (const f of data.building.features.slice(0, 120)) {
      if (f.geometry.type !== 'Polygon') throw new Error('building must be a polygon');
      const [lon, lat] = f.geometry.coordinates[0][0];
      expect(locate(lon, lat)).toEqual({ gu: f.properties.gu, dong: f.properties.dong });
    }
  });

  it('converts local metres <-> lon/lat consistently', () => {
    const [lon, lat] = toLonLat(1234, 2345);
    const [e, n] = toLocal(lon, lat);
    expect(e).toBeCloseTo(1234, 0);
    expect(n).toBeCloseTo(2345, 0);
    expect(locate(...toLonLat(-1, 5))).toBeNull();
    expect(locate(...toLonLat(AREA_SIZE_M + 1, 5))).toBeNull();
    expect(locate(...SAMPLE_CENTER)?.gu).toBe(GU_NAMES[4]);
  });

  it('makes the hill top the highest terrain point', () => {
    const top = sampleTerrainHeight(...toLonLat(3000, 3000));
    expect(top).toBeGreaterThan(150);
    expect(sampleTerrainHeight(...toLonLat(300, 300))).toBeLessThan(25);
  });

  it('keeps the coastline outside the terrain fade band, so no hill rises from the sea', () => {
    const c = AREA_SIZE_M / 2;
    for (let i = 0; i < 360; i++) {
      const theta = (i / 360) * Math.PI * 2;
      const r = coastRadius(theta);
      // Point just past the coast must have zero terrain height.
      const [lon, lat] = toLonLat(c + (r + 5) * Math.cos(theta), c + (r + 5) * Math.sin(theta));
      expect(sampleTerrainHeight(lon, lat)).toBeLessThan(2);
      // And the coast always stays outside the district grid.
      expect(Math.max(Math.abs(r * Math.cos(theta)), Math.abs(r * Math.sin(theta)))).toBeGreaterThan(c + TERRAIN_FADE_M / 2);
    }
    expect(data.land.features).toHaveLength(1);
  });

  it('fades the terrain to sea level outside the sample area without a step', () => {
    expect(sampleTerrainHeight(...toLonLat(-700, 1800))).toBe(0);
    expect(sampleTerrainHeight(...toLonLat(1800, AREA_SIZE_M + 2000))).toBe(0);
    const inside = sampleTerrainHeight(...toLonLat(0.5, 1800));
    const justOutside = sampleTerrainHeight(...toLonLat(-0.5, 1800));
    expect(Math.abs(inside - justOutside)).toBeLessThan(0.05);
  });
});

describe('camera math', () => {
  const fovy = Math.PI / 3;

  it('round-trips 2D view -> 3D camera -> 2D view', () => {
    const view = { lon: 126.97, lat: 37.56, resolution: 2.4, rotation: 0.3 };
    const cam = viewToCamera(view, 800, fovy);
    expect(cam.heading).toBeCloseTo(-0.3, 9);
    const back = cameraToView(cam, 800, fovy);
    expect(back.lon).toBe(view.lon);
    expect(back.resolution).toBeCloseTo(view.resolution, 6);
    expect(back.rotation).toBeCloseTo(view.rotation, 9);
  });

  it('clamps very close and very far views', () => {
    expect(viewToCamera({ lon: 127, lat: 37.5, resolution: 0.01, rotation: 0 }, 800, fovy).range).toBe(120);
    expect(viewToCamera({ lon: 127, lat: 37.5, resolution: 5000, rotation: 0 }, 800, fovy).range).toBe(60_000);
  });

  it('converts scale denominators', () => {
    const res = resolutionForScale(5000, 37.5);
    expect(scaleDenominator(res, 37.5)).toBeCloseTo(5000, 6);
  });

  it('normalises angles into (-PI, PI]', () => {
    expect(normalizeAngle(3 * Math.PI)).toBeCloseTo(Math.PI, 9);
    expect(normalizeAngle(-Math.PI)).toBeCloseTo(Math.PI, 9);
    expect(normalizeAngle(0.5)).toBe(0.5);
  });
});

describe('format', () => {
  it('formats lengths, areas and scales', () => {
    expect(formatLength(12.345)).toBe('12.3 m');
    expect(formatLength(1500)).toBe('1.50 km');
    expect(formatArea(2500)).toBe('2,500 m²');
    expect(formatArea(2_500_000)).toBe('2.500 km²');
    expect(formatScale(4987)).toBe('1:4,990');
    expect(formatScale(25_049)).toBe('1:25,000');
    expect(formatLength(-1)).toBe('-');
  });

  it('parses scale input', () => {
    expect(parseScale('1:5,000')).toBe(5000);
    expect(parseScale('25000')).toBe(25000);
    expect(parseScale('1:5')).toBeNull();
    expect(parseScale('abc')).toBeNull();
  });
});
