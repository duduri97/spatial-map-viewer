/** The city of 100,000 buildings in the 3D view. Only what the camera sees is loaded; colours and years are up to the graphics card. */
import {
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Cartographic,
  Cesium3DTileFeature,
  Cesium3DTileset,
  Color,
  CustomShader,
  HeadingPitchRange,
  ImageBasedLighting,
  type ImageryLayer,
  LightingModel,
  Math as CesiumMath,
  Rectangle,
  SingleTileImageryProvider,
  UniformType,
  VaryingType,
  type Viewer,
} from 'cesium';
import { YEAR_MIN } from '../geo/sampleData';
import { BLOCK_M, CITY_ORIGIN, CITY_RADIUS_M, FLOOR_M, PARKS, RIVER_HALF_M, USES, edge, riverNorth } from './city';
import { cityAxes, cityLonLat } from './geodesy';
import { yearCode } from './glb';
import type { TilesetExtras } from './tiles';

export interface CityPick {
  id: string;
  lon: number;
  lat: number;
  properties: Record<string, string | number>;
}

const PICK_COLOR = '#4338ca';
/** Anything higher than this above the ground is a building. */
const ROOF_M = 2;
const EDGE_M = 500;

/**
 * The shader lights the buildings itself, so no light from the sky is needed. Cesium would still draw a table for
 * reflections first, and the page stood still for 0.7 s because of that. If a later version calls it something else,
 * the city looks the same and only that wait comes back.
 */
function noSkyLight(): ImageBasedLighting {
  const light = new ImageBasedLighting({ imageBasedLightingFactor: Cartesian2.ZERO });
  (light as unknown as { update: () => void }).update = () => {};
  return light;
}

function cityShader(year: number): CustomShader {
  const [east, north, up] = cityAxes(0, 0);
  const light = Cartesian3.normalize(new Cartesian3(...([0, 1, 2].map((k) => -0.45 * east[k] - 0.55 * north[k] + 0.9 * up[k]) as [number, number, number])), new Cartesian3());
  return new CustomShader({
    lightingModel: LightingModel.UNLIT,
    uniforms: {
      u_year: { type: UniformType.FLOAT, value: yearCode(year) },
      u_light: { type: UniformType.VEC3, value: light },
      u_up: { type: UniformType.VEC3, value: new Cartesian3(...up) },
    },
    varyings: { v_building: VaryingType.VEC4 },
    vertexShaderText: `
      void vertexMain(VertexInput vsInput, inout czm_modelVertexOutput vsOutput) {
        v_building = vsInput.attributes.info;
        // A building of a later year shrinks to nothing.
        if (v_building.y > u_year + 0.5) vsOutput.positionMC = vec3(0.0);
      }`,
    fragmentShaderText: `
      void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
        vec3 color = v_building.x < 0.5 ? vec3(0.576, 0.773, 0.992) : v_building.x < 1.5 ? vec3(0.984, 0.749, 0.141)
          : v_building.x < 2.5 ? vec3(0.769, 0.710, 0.992) : vec3(0.431, 0.906, 0.718);
        if (v_building.y > 0.5 && abs(v_building.y - u_year) < 0.5 && v_building.z < 0.5) color = vec3(0.957, 0.447, 0.714);
        vec3 p = fsInput.attributes.positionEC;
        vec3 normal = normalize(cross(dFdx(p), dFdy(p)));
        float shade = 0.74 + 0.32 * max(dot(normal, normalize((czm_view * vec4(u_light, 0.0)).xyz)), 0.0);
        // Rows of windows, one for each floor, until they get too small to see.
        float floors = v_building.w * 0.25;
        float small = fwidth(floors);
        float wall = 1.0 - step(0.3, dot(normal, normalize((czm_view * vec4(u_up, 0.0)).xyz)));
        float row = abs(fract(floors) - 0.5);
        float window = (1.0 - smoothstep(0.22 - small, 0.22 + small, row)) * (1.0 - smoothstep(0.25, 0.6, small));
        color = mix(color, vec3(0.20, 0.29, 0.42), 0.36 * window * wall * (1.0 - v_building.z));
        color = mix(color, vec3(1.0), 0.22 * (1.0 - wall));
        material.diffuse = czm_srgbToLinear(color * shade);
      }`,
  });
}

/** Land, river, parks and avenues, drawn once. */
function drawGround(): HTMLCanvasElement {
  const size = 2048;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  const half = CITY_RADIUS_M + EDGE_M;
  const scale = size / (2 * half);
  const x = (e: number) => (e + half) * scale;
  const y = (n: number) => (half - n) * scale;
  const coast = new Path2D();
  for (let i = 0; i <= 360; i++) {
    const a = (i * Math.PI) / 180;
    const r = edge(a) + 260;
    coast.lineTo(x(r * Math.cos(a)), y(r * Math.sin(a)));
  }
  ctx.fillStyle = '#f1eee6';
  ctx.fill(coast);
  ctx.clip(coast);
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = '#ffffff';
  ctx.beginPath();
  for (let v = -half; v < half; v += BLOCK_M) {
    const at = Math.round(v / BLOCK_M) * BLOCK_M;
    ctx.moveTo(x(at), 0);
    ctx.lineTo(x(at), size);
    ctx.moveTo(0, y(at));
    ctx.lineTo(size, y(at));
  }
  ctx.stroke();
  ctx.fillStyle = '#bfe0b0';
  for (const p of PARKS) {
    ctx.beginPath();
    ctx.ellipse(x(p.e), y(p.n), p.re * scale, p.rn * scale, 0, 0, 2 * Math.PI);
    ctx.fill();
  }
  ctx.lineWidth = 2 * RIVER_HALF_M * scale;
  ctx.strokeStyle = '#9cc7d8';
  ctx.beginPath();
  for (let e = -half; e <= half; e += 100) ctx.lineTo(x(e), y(riverNorth(e)));
  ctx.stroke();
  return canvas;
}

export class City3D {
  tileset: Cesium3DTileset | null = null;
  private readonly viewer: Viewer;
  private readonly shader: CustomShader;
  private ground: ImageryLayer | null = null;
  private groundUrl = '';
  private gone = false;
  private selected: Cesium3DTileFeature | null = null;
  private year: number;
  private readonly onReady: () => void;
  ready = false;
  /** Files that did not arrive. */
  failed = 0;

  /** `onReady` runs once everything that the first look needs is on the screen. */
  constructor(viewer: Viewer, year: number, onReady: () => void) {
    this.viewer = viewer;
    this.onReady = onReady;
    this.year = year;
    this.shader = cityShader(year);
  }

  /** Resolves when the list of tiles is there; the buildings follow. False when it was closed in the meantime. */
  async load(url: string): Promise<boolean> {
    const tileset = await Cesium3DTileset.fromUrl(url, {
      maximumScreenSpaceError: 16,
      environmentMapOptions: { enabled: false },
      imageBasedLighting: noSkyLight(),
    });
    if (this.gone) {
      tileset.destroy();
      return false;
    }
    tileset.customShader = this.shader;
    this.tileset = this.viewer.scene.primitives.add(tileset) as Cesium3DTileset;
    tileset.initialTilesLoaded.addEventListener(() => {
      this.ready = true;
      this.onReady();
    });
    tileset.tileFailed.addEventListener(() => this.failed++);
    // The picked building goes away together with its tile.
    tileset.tileUnload.addEventListener((tile: { content?: unknown }) => {
      if (this.selected && tile.content === (this.selected as unknown as { content: unknown }).content) this.selected = null;
    });
    void this.addGround();
    return true;
  }

  private async addGround(): Promise<void> {
    const canvas = drawGround();
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done));
    if (!blob || this.gone) return;
    this.groundUrl = URL.createObjectURL(blob);
    const half = CITY_RADIUS_M + EDGE_M;
    const [west, south] = cityLonLat(-half, -half);
    const [east, north] = cityLonLat(half, half);
    this.ground = this.viewer.imageryLayers.addImageryProvider(
      new SingleTileImageryProvider({ url: this.groundUrl, rectangle: Rectangle.fromDegrees(west, south, east, north), tileWidth: canvas.width, tileHeight: canvas.height }),
    );
    this.viewer.scene.requestRender();
  }

  /** The first look: from the south over the river to the towers in the middle. */
  overview(duration = 0): void {
    const { clientWidth, clientHeight } = this.viewer.scene.canvas;
    const upright = clientWidth < clientHeight;
    const [lon, lat] = cityLonLat(300, 500);
    this.viewer.camera.flyToBoundingSphere(new BoundingSphere(Cartesian3.fromDegrees(lon, lat, 60), 1), {
      offset: new HeadingPitchRange(CesiumMath.toRadians(-24), CesiumMath.toRadians(-24), upright ? 4_600 : 3_600),
      duration,
    });
  }

  setYear(year: number): void {
    this.year = year;
    this.shader.setUniform('u_year', yearCode(year));
    this.viewer.scene.requestRender();
  }

  stats(): { total: number; newThisYear: number; byYear: { year: number; count: number }[] } {
    const byYear = (this.tileset?.extras as TilesetExtras | undefined)?.byYear ?? {};
    const upTo = Object.entries(byYear).filter(([y]) => Number(y) <= this.year);
    return {
      total: upTo.reduce((sum, [, count]) => sum + count, 0),
      newThisYear: byYear[this.year] ?? 0,
      byYear: upTo.filter(([y]) => Number(y) >= YEAR_MIN).map(([y, count]) => ({ year: Number(y), count })).reverse(),
    };
  }

  /** The building under the pointer, only a place for a far away box that stands for several, or null. */
  select(position: Cartesian2): CityPick | { lon: number; lat: number } | null {
    const { scene } = this.viewer;
    const picked: unknown = scene.pick(position);
    const at = scene.pickPositionSupported ? scene.pickPosition(position) : undefined;
    const c = at && Cartographic.fromCartesian(at);
    const place = c && { lon: CesiumMath.toDegrees(c.longitude), lat: CesiumMath.toDegrees(c.latitude) };
    this.deselect();
    if (!(picked instanceof Cesium3DTileFeature)) return c && place && c.height > ROOF_M ? place : null;
    picked.color = Color.fromCssColorString(PICK_COLOR);
    this.selected = picked;
    scene.requestRender();
    const [number, floors, use, year] = ['id', 'floors', 'use', 'year'].map((k) => Number(picked.getProperty(k)));
    return {
      id: `CITY-${String(number + 1).padStart(6, '0')}`,
      ...(place ?? { lon: CITY_ORIGIN.lon, lat: CITY_ORIGIN.lat }),
      properties: { name: `가상 건물 ${String(number + 1).padStart(6, '0')}`, use: USES[use], floors, heightM: Number((floors * FLOOR_M).toFixed(1)), builtYear: year },
    };
  }

  deselect(): void {
    if (this.selected) this.selected.color = Color.WHITE;
    this.selected = null;
    this.viewer.scene.requestRender();
  }

  destroy(): void {
    this.gone = true;
    this.selected = null;
    if (this.tileset) this.viewer.scene.primitives.remove(this.tileset);
    if (this.ground) this.viewer.imageryLayers.remove(this.ground, true);
    if (this.groundUrl) URL.revokeObjectURL(this.groundUrl);
    this.tileset = null;
    this.viewer.scene.requestRender();
  }
}
