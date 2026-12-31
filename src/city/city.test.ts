import { describe, expect, it } from 'vitest';
import { YEAR_MAX, YEAR_MIN } from '../geo/sampleData';
import { BLOCK_M, BUILDING_COUNT, FLOOR_M, buildCity, countByYear, isLand } from './city';
import { cityAxes, cityEcef } from './geodesy';
import { HUT_FLOORS, shapeOf } from './shapes';
import { QUARTER_TILE_M, STREET_TILE_M, buildTiles, simplify } from './tiles';

const city = buildCity();
const files = buildTiles(city);

/** Reads a file back the way a viewer does. */
function read(name: string) {
  const file = files.get(name) as Uint8Array;
  const words = new DataView(file.buffer);
  expect([words.getUint32(0, true), words.getUint32(8, true)]).toEqual([0x46546c67, file.length]);
  const jsonSize = words.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(file.subarray(20, 20 + jsonSize)));
  const start = 28 + jsonSize;
  expect(start % 8).toBe(0);
  const view = (i: number) => file.buffer.slice(start + gltf.bufferViews[i].byteOffset, start + gltf.bufferViews[i].byteOffset + gltf.bufferViews[i].byteLength) as ArrayBuffer;
  const m = gltf.nodes[0].matrix as number[];
  const position = new Uint16Array(view(0));
  const corner = (v: number) => {
    const [x, y, z] = [position[v * 4], position[v * 4 + 1], position[v * 4 + 2]];
    const p = [0, 1, 2].map((r) => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]);
    // glTF is y-up; the viewer turns (x, y, z) into (x, -z, y).
    return [p[0], -p[2], p[1]];
  };
  return { gltf, view, corner, info: new Uint8Array(view(1)), feature: new Uint16Array(view(2)), corners: gltf.accessors[0].count as number };
}
const names = [...files.keys()];
const streets = names.filter((n) => n.startsWith('s'));

describe('city', () => {
  it('has exactly 100,000 buildings, the same every time, none in water, parks or streets', () => {
    expect(city).toHaveLength(BUILDING_COUNT);
    expect(buildCity().slice(0, 500)).toEqual(city.slice(0, 500));
    for (const b of city) {
      const inBlock = (v: number) => ((v % BLOCK_M) + BLOCK_M) % BLOCK_M;
      const ok = isLand(b.e + b.w / 2, b.n + b.d / 2) || isLand(b.e, b.n) || isLand(b.e + b.w, b.n + b.d) || isLand(b.e + b.w, b.n) || isLand(b.e, b.n + b.d);
      const onLot = inBlock(b.e) >= 7.9 && inBlock(b.e) + b.w <= 152.2 && inBlock(b.n) >= 7.9 && inBlock(b.n) + b.d <= 152.2;
      if (!ok || !onLot || b.floors < 1 || b.floors > 60 || b.year > YEAR_MAX) throw new Error(JSON.stringify(b));
    }
  });

  it('counts every building in one year', () => {
    const years = countByYear(city);
    expect(Object.values(years).reduce((a, b) => a + b, 0)).toBe(BUILDING_COUNT);
    expect(years[YEAR_MIN]).toBe(city.filter((b) => b.year === YEAR_MIN).length);
  });
});

describe('shapes', () => {
  it('stay on their own ground, reach the height of the building and look to the outside', () => {
    const kinds = new Set<number>();
    for (const b of city) {
      const { points, faces } = shapeOf(b);
      const top = Math.max(...points.map((p) => p[2]));
      const inside = points.every(([e, n, z]) => e >= b.e - 1e-6 && n >= b.n - 1e-6 && e <= b.e + b.w + 1e-6 && n <= b.n + b.d + 1e-6 && z >= 0);
      if (!inside || top < b.floors || top > b.floors + HUT_FLOORS || !points.some((p) => p[2] === b.floors)) throw new Error(JSON.stringify(b));
      kinds.add(faces.length);
      // The faces of closed shapes without their floors enclose a positive volume when they all look outside.
      let volume = 0;
      for (let i = 0; i < faces.length; i += 3) {
        const [p, q, r] = [0, 1, 2].map((k) => points[faces[i + k]].map((v, a) => v - [b.e, b.n, 0][a]));
        volume += p[0] * (q[1] * r[2] - q[2] * r[1]) - p[1] * (q[0] * r[2] - q[2] * r[0]) + p[2] * (q[0] * r[1] - q[1] * r[0]);
        const up = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
        if (up < -1e-6) throw new Error(`a face of ${b.id} looks down`);
      }
      if (volume <= 0) throw new Error(`${b.id} is inside out`);
    }
    expect(kinds.size).toBeGreaterThanOrEqual(5);
  });
});

describe('tiles', () => {
  it('hold every building once, with its own year, floors and use', () => {
    const seen = new Set<number>();
    for (const name of streets) {
      const { view, info, feature, corners } = read(name);
      const [ids, years, floors, uses] = [new Uint32Array(view(4)), new Uint16Array(view(5)), new Uint8Array(view(6)), new Uint8Array(view(7))];
      ids.forEach((id, i) => {
        const b = city[id];
        seen.add(id);
        if (years[i] !== b.year || floors[i] !== b.floors || uses[i] !== b.use) throw new Error(`${name} ${id}`);
      });
      for (let v = 0; v < corners; v++) {
        const b = city[ids[feature[v * 2]]];
        if (info[v * 4] !== b.use || info[v * 4 + 1] !== Math.max(0, b.year - 2018) || info[v * 4 + 2] !== 0) throw new Error(`${name} corner ${v}`);
      }
    }
    expect(seen.size).toBe(BUILDING_COUNT);
  });

  it('put every corner within 2 cm of where it belongs, and in the whole city within 40 cm', () => {
    const off = (name: string, limit: number) => {
      const { view, corner, feature, corners } = read(name);
      const ids = new Uint32Array(view(4));
      let first = 0;
      for (let v = 0; v < corners; v++) {
        if (v > 0 && feature[v * 2] !== feature[v * 2 - 2]) first = v;
        const b = city[ids[feature[v * 2]]];
        if (!b) continue;
        const [e, n, floor] = shapeOf(b, name !== 'city.glb').points[v - first];
        const want = cityEcef(e, n, floor * FLOOR_M);
        const got = corner(v);
        const d = Math.hypot(got[0] - want[0], got[1] - want[1], got[2] - want[2]);
        if (d > limit) throw new Error(`${name}: ${d} m`);
      }
    };
    for (let i = 0; i < streets.length; i += 7) off(streets[i], 0.02);
    off('city.glb', 0.4);
  });

  it('keep every face looking outside after the turns of the file format', () => {
    const { corner, view } = read(streets[0]);
    const index = new Uint16Array(view(3));
    const up = cityAxes(0, 0)[2];
    const ground = corner(index[index.length - 1]);
    let volume = 0;
    for (let i = 0; i < index.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => corner(index[i + k]).map((v, axis) => v - ground[axis]));
      const [u, v] = [b, c].map((p) => p.map((x, axis) => x - a[axis]));
      const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const size = Math.hypot(...normal);
      expect([0, 1, 2].reduce((sum, axis) => sum + (normal[axis] / size) * up[axis], 0)).toBeGreaterThan(-0.02);
      volume += [0, 1, 2].reduce((sum, axis) => sum + normal[axis] * a[axis], 0) / 6;
    }
    expect(volume).toBeGreaterThan(0);
  });

  it('leave no gaps far away: groups cover every lower building, tall ones stay themselves', () => {
    for (const [tall, lots] of [[12, 2], [20, 4]] as const) {
      const boxes = simplify(city, tall, lots);
      const groups = boxes.filter((b) => b.id === undefined);
      expect(boxes.length - groups.length).toBe(city.filter((b) => b.floors >= tall).length);
      const cells = new Map<string, typeof groups>();
      const cell = (e: number, n: number) => `${Math.floor(e / BLOCK_M)}_${Math.floor(n / BLOCK_M)}`;
      for (const g of groups) cells.set(cell(g.e, g.n), [...(cells.get(cell(g.e, g.n)) ?? []), g]);
      for (const b of city) {
        if (b.floors >= tall) continue;
        const inside = cells.get(cell(b.e, b.n))?.some((g) => g.e <= b.e && g.n <= b.n && g.e + g.w >= b.e + b.w - 1e-6 && g.n + g.d >= b.n + b.d - 1e-6);
        if (!inside) throw new Error(`building ${b.id} is not covered`);
      }
    }
  });

  it('are listed in tileset.json, each inside its parent', () => {
    const { root, extras } = JSON.parse(new TextDecoder().decode(files.get('tileset.json')));
    expect(extras.buildings).toBe(BUILDING_COUNT);
    const listed: string[] = [];
    const walk = (t: { content: { uri: string }; children?: never[]; geometricError: number; boundingVolume: { region: number[] } }) => {
      listed.push(t.content.uri);
      for (const c of (t.children ?? []) as (typeof t)[]) {
        const [p, q] = [t.boundingVolume.region, c.boundingVolume.region];
        expect(q[0] >= p[0] - 1e-12 && q[1] >= p[1] - 1e-12 && q[2] <= p[2] + 1e-12 && q[3] <= p[3] + 1e-12).toBe(true);
        expect(c.geometricError).toBeLessThan(t.geometricError);
        walk(c);
      }
    };
    walk(root);
    expect(listed.sort()).toEqual(names.filter((n) => n.endsWith('.glb')).sort());
    expect(QUARTER_TILE_M % STREET_TILE_M).toBe(0);
  });

  it('stay small: the first file and the biggest street', () => {
    const sizes = (list: string[]) => list.map((n) => (files.get(n) as Uint8Array).length);
    console.log(`files ${files.size}, all ${(sizes(names).reduce((a, b) => a + b, 0) / 1e6).toFixed(1)} MB, city.glb ${sizes(['city.glb'])[0]}, biggest street ${Math.max(...sizes(streets))}`);
    expect(sizes(['city.glb'])[0]).toBeLessThan(2_500_000);
    expect(Math.max(...sizes(streets))).toBeLessThan(130_000);
  });
});
