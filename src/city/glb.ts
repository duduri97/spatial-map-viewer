/**
 * Writes buildings into one binary glTF file, as small as that goes: shared corners, 16-bit positions, no normals
 * (the shader works them out) and no floor. What the shader needs is with each corner, what a click shows is in a table.
 */
import { YEAR_MIN } from '../geo/sampleData.ts';
import { FLOOR_M } from './city.ts';
import { cityAxes, cityEcef, type Vec3 } from './geodesy.ts';
import { FLOOR_PARTS, shapeOf } from './shapes.ts';

export interface Box {
  e: number;
  n: number;
  w: number;
  d: number;
  floors: number;
  use: number;
  year: number;
  /** Missing for a box that stands for several far away buildings. */
  id?: number;
}

/** Older years all become 0: the time bar starts later. */
export const yearCode = (year: number) => Math.max(0, year - YEAR_MIN + 1);

const MAX_16_BIT = 65_535;
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function encodeBoxes(boxes: Box[], centreE: number, centreN: number, detail = true): Uint8Array {
  const meshes = boxes.map((b) => shapeOf(b, detail));
  const starts = meshes.map(() => 0);
  for (let i = 1; i < meshes.length; i++) starts[i] = starts[i - 1] + meshes[i - 1].points.length;
  const corners = meshes.reduce((sum, m) => sum + m.points.length, 0);
  const origin = cityEcef(centreE, centreN, 0);
  const axes = cityAxes(centreE, centreN);
  const local = new Float64Array(corners * 3);
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  meshes.forEach((m, i) => {
    m.points.forEach(([e, n, floor], c) => {
      const p = cityEcef(e, n, floor * FLOOR_M);
      const from: Vec3 = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
      for (let a = 0; a < 3; a++) {
        const v = dot(from, axes[a]);
        local[(starts[i] + c) * 3 + a] = v;
        low[a] = Math.min(low[a], v);
        high[a] = Math.max(high[a], v);
      }
    });
  });
  const step = high.map((h, a) => (h - low[a]) / MAX_16_BIT || 1);

  const position = new Uint16Array(corners * 4);
  const info = new Uint8Array(corners * 4);
  const feature = new Uint16Array(corners * 2);
  const wide = corners > MAX_16_BIT;
  const indices = meshes.flatMap((m, i) => m.faces.map((f) => starts[i] + f));
  const index = wide ? Uint32Array.from(indices) : Uint16Array.from(indices);
  const real = boxes.filter((b) => b.id !== undefined);
  if (real.length >= MAX_16_BIT) throw new Error('too many buildings for one file');
  let next = 0;
  boxes.forEach((b, i) => {
    const row = b.id === undefined ? real.length : next++;
    meshes[i].points.forEach(([, , floor], c) => {
      const v = starts[i] + c;
      for (let a = 0; a < 3; a++) position[v * 4 + a] = Math.round((local[v * 3 + a] - low[a]) / step[a]);
      info.set([b.use, yearCode(b.year), b.id === undefined ? 1 : 0, Math.round(floor * FLOOR_PARTS)], v * 4);
      feature[v * 2] = Math.min(row, MAX_16_BIT);
    });
  });

  // From 16-bit steps to earth-centred metres. The viewer turns glTF's y-up into z-up, so that turn is undone here.
  const column = (axis: Vec3, scale: number) => [axis[0] * scale, axis[2] * scale, -axis[1] * scale, 0];
  const at = [0, 1, 2].map((k) => origin[k] + axes.reduce((sum, axis, a) => sum + axis[k] * low[a], 0));
  const matrix = [...axes.flatMap((axis, a) => column(axis, step[a])), at[0], at[2], -at[1], 1];

  const parts: Uint8Array[] = [
    new Uint8Array(position.buffer),
    info,
    new Uint8Array(feature.buffer),
    new Uint8Array(index.buffer),
    ...(real.length
      ? [
          new Uint8Array(Uint32Array.from(real, (b) => b.id as number).buffer),
          new Uint8Array(Uint16Array.from(real, (b) => b.year).buffer),
          Uint8Array.from(real, (b) => b.floors),
          Uint8Array.from(real, (b) => b.use),
        ]
      : []),
  ];
  let size = 0;
  const views = parts.map((p, i) => {
    const view = {
      buffer: 0,
      byteOffset: size,
      byteLength: p.length,
      ...(i === 0 ? { byteStride: 8, target: 34962 } : i < 3 ? { byteStride: 4, target: 34962 } : i === 3 ? { target: 34963 } : {}),
    };
    size += Math.ceil(p.length / 8) * 8;
    return view;
  });
  const top = [0, 1, 2].map((a) => Math.round((high[a] - low[a]) / step[a]));
  const table = real.length > 0;
  const gltf = {
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_mesh_quantization', 'KHR_materials_unlit', ...(table ? ['EXT_mesh_features', 'EXT_structural_metadata'] : [])],
    extensionsRequired: ['KHR_mesh_quantization'],
    ...(table && {
      extensions: {
        EXT_structural_metadata: {
          schema: {
            id: 'city',
            classes: {
              building: {
                properties: {
                  id: { type: 'SCALAR', componentType: 'UINT32' },
                  year: { type: 'SCALAR', componentType: 'UINT16' },
                  floors: { type: 'SCALAR', componentType: 'UINT8' },
                  use: { type: 'SCALAR', componentType: 'UINT8' },
                },
              },
            },
          },
          propertyTables: [{ class: 'building', count: real.length, properties: { id: { values: 4 }, year: { values: 5 }, floors: { values: 6 }, use: { values: 7 } } }],
        },
      },
    }),
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, matrix }],
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0, _INFO: 1, _FEATURE_ID_0: 2 },
            indices: 3,
            material: 0,
            ...(table && { extensions: { EXT_mesh_features: { featureIds: [{ featureCount: real.length, nullFeatureId: real.length, attribute: 0, propertyTable: 0 }] } } }),
          },
        ],
      },
    ],
    materials: [{ extensions: { KHR_materials_unlit: {} } }],
    buffers: [{ byteLength: size }],
    bufferViews: views,
    accessors: [
      { bufferView: 0, componentType: 5123, count: corners, type: 'VEC3', min: [0, 0, 0], max: top },
      { bufferView: 1, componentType: 5121, count: corners, type: 'VEC4' },
      { bufferView: 2, componentType: 5123, count: corners, type: 'SCALAR' },
      { bufferView: 3, componentType: wide ? 5125 : 5123, count: index.length, type: 'SCALAR' },
    ],
  };
  const json = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonSize = Math.ceil(json.length / 4) * 4;
  // The binary part starts on a multiple of 8, or the table could not be read in place.
  const pad = (20 + jsonSize + 8) % 8;
  const file = new Uint8Array(12 + 8 + jsonSize + pad + 8 + size);
  const words = new DataView(file.buffer);
  [0x46546c67, 2, file.length, jsonSize + pad, 0x4e4f534a].forEach((w, i) => words.setUint32(i * 4, w, true));
  file.fill(0x20, 20, 20 + jsonSize + pad);
  file.set(json, 20);
  const start = 20 + jsonSize + pad;
  words.setUint32(start, size, true);
  words.setUint32(start + 4, 0x004e4942, true);
  parts.forEach((p, i) => file.set(p, start + 8 + views[i].byteOffset));
  return file;
}
