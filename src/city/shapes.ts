/** What a building looks like. All shapes stay on the building's own ground and reach exactly its height. */
import type { Box } from './glb.ts';

/** East and north in metres, height in floors. */
export type Point = [number, number, number];
export interface Mesh {
  points: Point[];
  faces: number[];
}

/** Heights are kept in quarters of a floor. */
export const FLOOR_PARTS = 4;
/** The little house for the lift on a flat roof is on top of the building's height. */
export const HUT_FLOORS = 1;

const quarter = (floors: number) => Math.round(floors * FLOOR_PARTS) / FLOOR_PARTS;

/** An upright shape over a ring that runs anticlockwise. */
function prism(mesh: Mesh, ring: [number, number][], from: number, to: number): void {
  const at = mesh.points.length;
  const n = ring.length;
  for (const z of [from, to]) for (const [e, no] of ring) mesh.points.push([e, no, z]);
  for (let i = 1; i < n - 1; i++) mesh.faces.push(at + n, at + n + i, at + n + i + 1);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    mesh.faces.push(at + i, at + j, at + n + j, at + i, at + n + j, at + n + i);
  }
}
const rect = (e: number, n: number, w: number, d: number): [number, number][] => [[e, n], [e + w, n], [e + w, n + d], [e, n + d]];

function gable(mesh: Mesh, { e, n, w, d, floors }: Box): void {
  const eaves = quarter(floors - 0.5);
  const at = mesh.points.length;
  const long = w >= d;
  // The ridge runs along the longer side: corners 0-1 and 3-2 are parallel to it.
  const ring = long ? rect(e, n, w, d) : ([[e + w, n], [e + w, n + d], [e, n + d], [e, n]] as [number, number][]);
  for (const z of [0, eaves]) for (const [x, y] of ring) mesh.points.push([x, y, z]);
  if (long) mesh.points.push([e, n + d / 2, floors], [e + w, n + d / 2, floors]);
  else mesh.points.push([e + w / 2, n, floors], [e + w / 2, n + d, floors]);
  const faces = [0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7, 4, 5, 9, 4, 9, 8, 6, 7, 8, 6, 8, 9, 5, 6, 9, 7, 4, 8];
  mesh.faces.push(...faces.map((f) => at + f));
}

/** Without `detail` every building is a plain block, for the view from far away. */
export function shapeOf(box: Box, detail = true): Mesh {
  const mesh: Mesh = { points: [], faces: [] };
  const { id, e, n, w, d, floors, use } = box;
  if (id === undefined || !detail) {
    prism(mesh, rect(e, n, w, d), 0, quarter(floors));
    return mesh;
  }
  const pick = ((id * 2_654_435_761) % 2 ** 32) / 2 ** 32;
  if (floors <= 3 && use === 0) {
    gable(mesh, box);
  } else if (floors >= 14 && pick < 0.25) {
    // Eight sides.
    const [a, b] = [w * 0.29, d * 0.29];
    prism(mesh, [[e + a, n], [e + w - a, n], [e + w, n + b], [e + w, n + d - b], [e + w - a, n + d], [e + a, n + d], [e, n + d - b], [e, n + b]], 0, floors);
    prism(mesh, rect(e + w * 0.35, n + d * 0.35, w * 0.3, d * 0.3), floors, floors + HUT_FLOORS);
  } else if (floors >= 14 && pick < 0.75) {
    // Narrower towards the top, in three steps.
    const [low, mid] = [Math.round(floors * 0.35), Math.round(floors * 0.75)];
    prism(mesh, rect(e, n, w, d), 0, low);
    prism(mesh, rect(e + w * 0.1, n + d * 0.1, w * 0.8, d * 0.8), low, mid);
    prism(mesh, rect(e + w * 0.22, n + d * 0.22, w * 0.56, d * 0.56), mid, floors);
  } else if (floors >= 2 && pick < 0.4) {
    // Two wings at a right angle, the second one lower.
    prism(mesh, rect(e, n, w, d * 0.45), 0, floors);
    const east = pick < 0.2;
    prism(mesh, rect(east ? e + w * 0.55 : e, n + d * 0.45, w * 0.45, d * 0.55), 0, Math.max(1, floors - 1));
  } else if (floors >= 6 && use === 0) {
    // A block of flats: long, thin and turned to the south.
    prism(mesh, rect(e, n + d * 0.25, w, d * 0.5), 0, floors);
    for (const at of [0.2, 0.7]) prism(mesh, rect(e + w * at, n + d * 0.45, w * 0.12, d * 0.25), floors, floors + HUT_FLOORS);
  } else {
    prism(mesh, rect(e, n, w, d), 0, floors);
    if (floors >= 3) prism(mesh, rect(e + w * 0.12, n + d * 0.6, w * 0.3, d * 0.28), floors, floors + HUT_FLOORS);
  }
  return mesh;
}
