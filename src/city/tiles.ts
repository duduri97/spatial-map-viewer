/**
 * The city as 3D Tiles in three steps: everything as blocks, quarters with small groups of buildings, and streets with
 * every building. Tall buildings are always themselves, because the skyline is what one sees from far away.
 */
import { BLOCK_M, CITY_RADIUS_M, FLOOR_M, LOT_M, countByYear, type Building } from './city.ts';
import { cityRegion } from './geodesy.ts';
import { encodeBoxes, type Box } from './glb.ts';
import { HUT_FLOORS } from './shapes.ts';

export const STREET_TILE_M = 640;
export const QUARTER_TILE_M = 2_560;
const TALL_IN_QUARTER = 12;
const TALL_IN_CITY = 20;
/** How far off, in metres, a step is from the real buildings. The viewer goes on to the next one when that shows. */
const ERROR_CITY_M = 70;
const ERROR_QUARTER_M = 22;
/** Without the city at all. High enough that it never vanishes, however far the camera goes. */
const ERROR_NOTHING_M = 4_000;

interface Tile {
  boundingVolume: { region: number[] };
  geometricError: number;
  refine?: 'REPLACE';
  content: { uri: string };
  children?: Tile[];
}
export interface TilesetExtras {
  buildings: number;
  byYear: Record<number, number>;
}

function groupBy<T>(list: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of list) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}
const cellOf = (b: Building, size: number) => `${Math.floor(b.e / size)}_${Math.floor(b.n / size)}`;

/** One box for all lower buildings on `lots` by `lots` lots, as high as they are on average. */
export function simplify(city: Building[], tall: number, lots: 2 | 4): Box[] {
  const side = lots * LOT_M;
  const lotOf = (v: number) => {
    const block = Math.floor(v / BLOCK_M);
    return block * BLOCK_M + 8 + Math.floor((v - block * BLOCK_M - 8) / side) * side;
  };
  const boxes: Box[] = city.filter((b) => b.floors >= tall);
  for (const group of groupBy(city.filter((b) => b.floors < tall), (b) => `${lotOf(b.e)}_${lotOf(b.n)}`).values()) {
    const uses = [0, 0, 0, 0];
    for (const b of group) uses[b.use]++;
    boxes.push({
      e: Math.min(...group.map((b) => b.e)),
      n: Math.min(...group.map((b) => b.n)),
      w: Math.max(...group.map((b) => b.e + b.w)) - Math.min(...group.map((b) => b.e)),
      d: Math.max(...group.map((b) => b.n + b.d)) - Math.min(...group.map((b) => b.n)),
      floors: group.reduce((sum, b) => sum + b.floors, 0) / group.length,
      use: uses.indexOf(Math.max(...uses)),
      // It stands from the year in which half of its buildings do.
      year: group.map((b) => b.year).sort((a, b) => a - b)[(group.length - 1) >> 1],
    });
  }
  return boxes;
}

/** Every file of the tileset by its name. */
export function buildTiles(city: Building[]): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const top = (city.reduce((most, b) => Math.max(most, b.floors), 0) + HUT_FLOORS) * FLOOR_M + 1;
  const tile = (name: string, boxes: Box[], size: number, x: number, y: number, geometricError: number): Tile => {
    files.set(`${name}.glb`, encodeBoxes(boxes, (x + 0.5) * size, (y + 0.5) * size));
    return { boundingVolume: { region: cityRegion(x * size, y * size, (x + 1) * size, (y + 1) * size, top) }, geometricError, content: { uri: `${name}.glb` } };
  };
  const quarters: Tile[] = [];
  for (const [key, inQuarter] of groupBy(city, (b) => cellOf(b, QUARTER_TILE_M))) {
    const [x, y] = key.split('_').map(Number);
    quarters.push({
      ...tile(`q${key}`, simplify(inQuarter, TALL_IN_QUARTER, 2), QUARTER_TILE_M, x, y, ERROR_QUARTER_M),
      refine: 'REPLACE',
      children: [...groupBy(inQuarter, (b) => cellOf(b, STREET_TILE_M))].map(([street, inStreet]) => {
        const [sx, sy] = street.split('_').map(Number);
        return tile(`s${street}`, inStreet, STREET_TILE_M, sx, sy, 0);
      }),
    });
  }
  files.set('city.glb', encodeBoxes(simplify(city, TALL_IN_CITY, 4), 0, 0, false));
  // Quarters reach a little past the coast.
  const half = Math.ceil(CITY_RADIUS_M / QUARTER_TILE_M) * QUARTER_TILE_M;
  const extras: TilesetExtras = { buildings: city.length, byYear: countByYear(city) };
  const root: Tile = {
    boundingVolume: { region: cityRegion(-half, -half, half, half, top) },
    geometricError: ERROR_CITY_M,
    refine: 'REPLACE',
    content: { uri: 'city.glb' },
    children: quarters,
  };
  files.set('tileset.json', new TextEncoder().encode(JSON.stringify({ asset: { version: '1.1' }, extras, geometricError: ERROR_NOTHING_M, root })));
  return files;
}
