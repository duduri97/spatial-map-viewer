/**
 * One page, three ways to draw the same 100,000 buildings: ?m=entity, ?m=merged or ?m=tiles.
 * Times come from the pixels on the screen, not from "ready" events. Started by bench/city.mjs.
 */
import {
  Cartesian3,
  Color,
  ColorGeometryInstanceAttribute,
  ColorMaterialProperty,
  ConstantProperty,
  GeometryInstance,
  Math as CesiumMath,
  PerInstanceColorAppearance,
  PolygonGeometry,
  PolygonHierarchy,
  Primitive,
  Viewer,
} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { FLOOR_M } from '../src/city/city.ts';
import { City3D } from '../src/city/city3d';
import { cityLonLat } from '../src/city/geodesy.ts';

const STILL_MS = 1_500;
const MOVE_MS = 4_000;
const COLORS = ['#93c5fd', '#fbbf24', '#c4b5fd', '#6ee7b7'].map((c) => Color.fromCssColorString(c));
const mode = new URLSearchParams(location.search).get('m');

const viewer = new Viewer('c', {
  baseLayer: false, baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false, navigationHelpButton: false,
  animation: false, timeline: false, fullscreenButton: false, infoBox: false, selectionIndicator: false, skyBox: false, skyAtmosphere: false,
});
const { scene } = viewer;
scene.globe.show = false;
scene.backgroundColor = Color.BLACK;
const gl = scene.canvas.getContext('webgl2') as WebGL2RenderingContext;
const info = gl.getExtension('WEBGL_debug_renderer_info');

/** Flies from high above the towers down to the streets. `t` goes from 0 to 1. */
function look(t: number): void {
  const [lon, lat] = cityLonLat(1_800 - 900 * t, -2_800 + 2_300 * t);
  viewer.camera.setView({
    destination: Cartesian3.fromDegrees(lon, lat, 1_600 - 1_300 * t),
    orientation: { heading: CesiumMath.toRadians(-24 + 50 * t), pitch: CesiumMath.toRadians(-24 + 6 * t), roll: 0 },
  });
}
const shot = new City3D(viewer, 2025, () => {});
look(0);

// The longest time in which the page could not answer.
let last = performance.now();
let blocked = 0;
const watch = setInterval(() => {
  const t = performance.now();
  blocked = Math.max(blocked, t - last);
  last = t;
}, 10);

// How many of some 30,000 sampled pixels show a building.
const [width, height] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
const line = new Uint8Array(width * 4);
let first = 0;
let painted = 0;
let since = 0;
let sampled = 0;
const stopCounting = scene.postRender.addEventListener(() => {
  const t = performance.now();
  if (t - sampled < 50) return;
  sampled = t;
  let count = 0;
  for (let k = 1; k < 20; k++) {
    gl.readPixels(0, Math.floor((height * k) / 20), width, 1, gl.RGBA, gl.UNSIGNED_BYTE, line);
    for (let i = 0; i < width; i++) if (line[i * 4] + line[i * 4 + 1] + line[i * 4 + 2] > 30) count++;
  }
  if (count > 300 && !first) first = t;
  if (Math.abs(count - painted) > Math.max(20, painted * 0.002)) {
    painted = count;
    since = t;
  }
});

interface Plain { e: number; n: number; w: number; d: number; height: number; use: number }
async function download(): Promise<Plain[]> {
  const view = new DataView(await (await fetch('/buildings.bin')).arrayBuffer());
  return Array.from({ length: view.byteLength / 14 }, (_, i) => {
    const at = i * 14;
    return {
      e: view.getInt32(at, true) / 10, n: view.getInt32(at + 4, true) / 10, w: view.getUint16(at + 8, true) / 10, d: view.getUint16(at + 10, true) / 10,
      height: view.getUint8(at + 12) * FLOOR_M, use: view.getUint8(at + 13),
    };
  });
}
const ground = (b: Plain) =>
  new PolygonHierarchy(Cartesian3.fromDegreesArray([[b.e, b.n], [b.e + b.w, b.n], [b.e + b.w, b.n + b.d], [b.e, b.n + b.d]].flatMap(([e, n]) => cityLonLat(e, n))));

if (mode === 'tiles') {
  await shot.load('/city/tileset.json');
} else if (mode === 'entity') {
  for (const b of await download()) {
    viewer.entities.add({
      polygon: { hierarchy: ground(b), material: new ColorMaterialProperty(COLORS[b.use]), height: new ConstantProperty(0), extrudedHeight: new ConstantProperty(b.height), outline: false },
    });
  }
} else {
  const geometryInstances = (await download()).map(
    (b, id) =>
      new GeometryInstance({
        id,
        geometry: new PolygonGeometry({ polygonHierarchy: ground(b), height: 0, extrudedHeight: b.height, vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT }),
        attributes: { color: ColorGeometryInstanceAttribute.fromColor(COLORS[b.use]) },
      }),
  );
  scene.primitives.add(new Primitive({ geometryInstances, appearance: new PerInstanceColorAppearance({ translucent: false, closed: true }) }));
}

const out = window as unknown as { drawn?: boolean; result?: object };
const frame = () => new Promise<void>((done) => {
  const off = scene.postRender.addEventListener(() => {
    off();
    done();
  });
});
let loading = 0;
while (!first || performance.now() - Math.max(since, loading) < STILL_MS) {
  // Finer tiles hardly change the number of painted pixels, so the last one counts as well.
  if (shot.tileset && !shot.tileset.tilesLoaded) loading = performance.now();
  await frame();
}
const full = Math.max(since, loading);
stopCounting();
clearInterval(watch);
out.drawn = true;
await new Promise((done) => setTimeout(done, 1_000));

const frames: number[] = [];
const start = performance.now();
let before = start;
await new Promise<void>((done) => {
  const off = scene.postRender.addEventListener(() => {
    const t = performance.now();
    frames.push(t - before);
    before = t;
    if (t - start < MOVE_MS) return look((t - start) / MOVE_MS);
    off();
    done();
  });
});
frames.sort((a, b) => a - b);
out.result = {
  first: Math.round(first), full: Math.round(full), blocked: Math.round(blocked),
  frameP95: Number(frames[Math.floor(frames.length * 0.95)].toFixed(1)),
  painted, gpu: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '',
};
