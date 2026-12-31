/**
 * Cesium 3D view, loaded on demand. Runs without a Cesium ion token:
 * - ground: the generated island, roads and parks drawn to a canvas and draped as one image tile
 *   (OpenStreetMap tiles only as an optional reference background; no ion / Bing imagery)
 * - terrain: CustomHeightmapTerrainProvider built from the synthetic sample terrain function
 * - buildings: sample footprints extruded by floor count, and a second city of 100,000 buildings as 3D Tiles (src/city)
 */
import {
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Cartographic,
  CallbackProperty,
  Color,
  ColorMaterialProperty,
  ConstantProperty,
  CustomHeightmapTerrainProvider,
  EllipsoidTerrainProvider,
  Entity,
  HeadingPitchRange,
  HorizontalOrigin,
  type ImageryLayer,
  LabelStyle,
  Math as CesiumMath,
  Matrix4,
  OpenStreetMapImageryProvider,
  PerspectiveFrustum,
  PolygonHierarchy,
  PolylineDashMaterialProperty,
  Ray,
  Rectangle,
  SingleTileImageryProvider,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  VerticalOrigin,
  Viewer,
  HeightReference,
  NearFarScalar,
  DistanceDisplayCondition,
  type TerrainProvider,
} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';

import type { BuildingProps, SampleData } from './geo/sampleData';
import { AREA_SIZE_M, sampleTerrainHeight, toLonLat, YEAR_MAX } from './geo/sampleData';
import { DEFAULT_PITCH, cameraToView, viewToCamera, type MapView2D } from './geo/cameraMath';
import { formatLength } from './geo/format';
import type { BasemapId, SelectedFeature } from './map2d';
import { Replay3D, type Playing } from './replay/replay3d';
import { City3D } from './city/city3d';

const USE_COLORS: Record<string, string> = { 주거: '#93c5fd', 상업: '#fbbf24', 업무: '#c4b5fd', 공공: '#6ee7b7' };
const NEW_COLOR = '#f472b6';
const PICK_COLOR = '#4338ca';

interface BuildingEntity {
  entity: Entity;
  props: BuildingProps;
  center: [number, number];
}

export interface Layers3D {
  imagery: { on: boolean; opacity: number };
  terrain: { on: boolean; exaggeration: number };
  buildings: { on: boolean; opacity: number };
  boundaries: { on: boolean };
  year: number;
  basemap: BasemapId;
}

export class Map3D {
  readonly viewer: Viewer;
  private readonly data: SampleData;
  private groundLayer: ImageryLayer | null = null;
  private osmLayer: ImageryLayer | null = null;
  private groundDark: boolean | null = null;
  private buildings: BuildingEntity[] = [];
  private boundaryEntities: Entity[] = [];
  private state: Layers3D;
  private selected: BuildingEntity | null = null;
  private selectHandlers: ((s: SelectedFeature | null) => void)[] = [];
  private handler: ScreenSpaceEventHandler;
  private measuring = false;
  private measurePoints: Cartesian3[] = [];
  private measureEntities: Entity[] = [];
  private measureLine: Entity | null = null;
  private onMeasure: ((text: string, done: boolean) => void) | null = null;
  /** Recorded requests over the city, while that is open. */
  replay: Replay3D | null = null;
  private onCall: ((i: number) => void) | null = null;
  /** The city of 100,000 buildings, while that is open. */
  city: City3D | null = null;

  constructor(container: HTMLElement, data: SampleData, initial: Layers3D) {
    this.data = data;
    this.state = structuredClone(initial);
    this.viewer = new Viewer(container, {
      baseLayer: false,
      terrainProvider: new EllipsoidTerrainProvider(),
      baseLayerPicker: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      animation: false,
      timeline: false,
      fullscreenButton: false,
      infoBox: false,
      selectionIndicator: false,
      requestRenderMode: true,
      maximumRenderTimeChange: Infinity,
    });
    const scene = this.viewer.scene;
    scene.globe.depthTestAgainstTerrain = true;
    scene.globe.baseColor = Color.fromCssColorString('#9cc7d8');
    scene.screenSpaceCameraController.minimumZoomDistance = 40;
    scene.screenSpaceCameraController.maximumZoomDistance = 80_000;
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = true;
    this.viewer.cesiumWidget.creditContainer.classList.add('credits-3d');

    this.buildBuildings();
    this.buildBoundaries();
    this.applyAll();

    this.handler = new ScreenSpaceEventHandler(scene.canvas);
    this.handler.setInputAction((e: { position: Cartesian2 }) => this.onClick(e.position), ScreenSpaceEventType.LEFT_CLICK);
    this.handler.setInputAction(() => this.finishMeasure(), ScreenSpaceEventType.RIGHT_CLICK);
    this.handler.setInputAction(() => this.finishMeasure(), ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    this.handler.setInputAction((e: { endPosition: Cartesian2 }) => {
      if (this.measuring) return;
      if (this.replay) {
        scene.canvas.style.cursor = this.replay.pick(e.endPosition) >= 0 ? 'pointer' : '';
        return;
      }
      if (this.city) return;
      const picked = scene.pick(e.endPosition);
      scene.canvas.style.cursor = picked?.id && this.buildingOf(picked.id) ? 'pointer' : '';
    }, ScreenSpaceEventType.MOUSE_MOVE);
  }

  private request(): void {
    this.viewer.scene.requestRender();
  }

  private terrainBase(lon: number, lat: number): number {
    return this.state.terrain.on ? sampleTerrainHeight(lon, lat) * this.state.terrain.exaggeration : 0;
  }

  private buildBuildings(): void {
    for (const f of this.data.building.features) {
      if (f.geometry.type !== 'Polygon') continue;
      const ring = f.geometry.coordinates[0];
      const flat = ring.slice(0, -1).flat();
      const lons = ring.map((p) => p[0]);
      const lats = ring.map((p) => p[1]);
      const center: [number, number] = [(Math.min(...lons) + Math.max(...lons)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2];
      const entity = this.viewer.entities.add({
        id: f.id,
        name: f.properties.name,
        polygon: {
          hierarchy: new PolygonHierarchy(Cartesian3.fromDegreesArray(flat)),
          material: new ColorMaterialProperty(Color.WHITE),
          outline: false,
        },
      });
      this.buildings.push({ entity, props: f.properties, center });
    }
  }

  private buildBoundaries(): void {
    for (const f of this.data.gu.features) {
      if (f.geometry.type !== 'Polygon') continue;
      const ring = f.geometry.coordinates[0];
      this.boundaryEntities.push(
        this.viewer.entities.add({
          polyline: {
            positions: Cartesian3.fromDegreesArray(ring.flat()),
            width: 3,
            clampToGround: true,
            material: new PolylineDashMaterialProperty({ color: Color.fromCssColorString('#38bdf8'), dashLength: 18 }),
          },
        }),
      );
      const lons = ring.map((p) => p[0]);
      const lats = ring.map((p) => p[1]);
      this.boundaryEntities.push(
        this.viewer.entities.add({
          position: Cartesian3.fromDegrees((Math.min(...lons) + Math.max(...lons)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2),
          label: {
            text: String(f.properties.name),
            font: '700 16px Pretendard, system-ui, sans-serif',
            fillColor: Color.WHITE,
            outlineColor: Color.fromCssColorString('#0c4a6e'),
            outlineWidth: 4,
            style: LabelStyle.FILL_AND_OUTLINE,
            heightReference: HeightReference.CLAMP_TO_GROUND,
            verticalOrigin: VerticalOrigin.BOTTOM,
            horizontalOrigin: HorizontalOrigin.CENTER,
            pixelOffset: new Cartesian2(0, -12),
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
            scaleByDistance: new NearFarScalar(800, 1.1, 9000, 0.7),
            distanceDisplayCondition: new DistanceDisplayCondition(0, 14_000),
          },
        }),
      );
    }
  }

  private makeTerrain(): TerrainProvider {
    if (!this.state.terrain.on) return new EllipsoidTerrainProvider();
    const exaggeration = this.state.terrain.exaggeration;
    const size = 33;
    const provider: CustomHeightmapTerrainProvider = new CustomHeightmapTerrainProvider({
      width: size,
      height: size,
      callback: (x, y, level) => {
        const rect = provider.tilingScheme.tileXYToRectangle(x, y, level);
        const heights = new Float32Array(size * size);
        const west = CesiumMath.toDegrees(rect.west);
        const east = CesiumMath.toDegrees(rect.east);
        const north = CesiumMath.toDegrees(rect.north);
        const south = CesiumMath.toDegrees(rect.south);
        for (let r = 0; r < size; r++) {
          const lat = north - ((north - south) * r) / (size - 1);
          for (let c = 0; c < size; c++) {
            const lon = west + ((east - west) * c) / (size - 1);
            heights[r * size + c] = sampleTerrainHeight(lon, lat) * exaggeration;
          }
        }
        return heights;
      },
    });
    return provider;
  }

  private applyAll(): void {
    this.applyImagery();
    this.viewer.terrainProvider = this.makeTerrain();
    this.applyBuildings();
    this.applyBoundaries();
  }

  /** Draws land, parks, roads and neighbourhood lines of the sample city into one geographic image. */
  private groundTexture(dark: boolean): { url: string; rectangle: Rectangle; size: number } {
    const ring = this.data.land.features[0].geometry.coordinates[0] as [number, number][];
    const lons = ring.map((p) => p[0]);
    const lats = ring.map((p) => p[1]);
    // Pad the image with a transparent margin: Cesium clamps edge pixels, so land touching the edge would smear outward.
    const padLon = (Math.max(...lons) - Math.min(...lons)) * 0.06;
    const padLat = (Math.max(...lats) - Math.min(...lats)) * 0.06;
    const west = Math.min(...lons) - padLon;
    const east = Math.max(...lons) + padLon;
    const south = Math.min(...lats) - padLat;
    const north = Math.max(...lats) + padLat;
    const size = 3072;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    const px = (lon: number, lat: number): [number, number] => [((lon - west) / (east - west)) * size, ((north - lat) / (north - south)) * size];
    const metresPerPx = ((east - west) * 111_320 * Math.cos((((north + south) / 2) * Math.PI) / 180)) / size;
    const path = (coords: [number, number][]) => {
      ctx.beginPath();
      coords.forEach(([lon, lat], i) => (i ? ctx.lineTo(...px(lon, lat)) : ctx.moveTo(...px(lon, lat))));
    };
    path(ring);
    ctx.fillStyle = dark ? '#2a2f3b' : '#f1eee6';
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = dark ? '#475569' : '#d6e4ea';
    ctx.stroke();
    // Hillshade and 20 m contours from the sample terrain, clipped to the island.
    ctx.save();
    path(ring);
    ctx.clip();
    const cells = 192;
    const cw = size / cells;
    const heightAt = (cx: number, cy: number) =>
      sampleTerrainHeight(west + ((cx + 0.5) / cells) * (east - west), north - ((cy + 0.5) / cells) * (north - south));
    const grid: number[][] = [];
    for (let y = 0; y <= cells; y++) {
      const row: number[] = [];
      for (let x = 0; x <= cells; x++) row.push(heightAt(x, y));
      grid.push(row);
    }
    const cellM = metresPerPx * cw;
    // Shade a small image, then let the canvas scale it up smoothly (no blocky cells).
    const shadeCanvas = document.createElement('canvas');
    shadeCanvas.width = cells;
    shadeCanvas.height = cells;
    const sctx = shadeCanvas.getContext('2d') as CanvasRenderingContext2D;
    const img = sctx.createImageData(cells, cells);
    for (let y = 0; y < cells; y++) {
      for (let x = 0; x < cells; x++) {
        // Light from the north-west: slopes rising to the east or to the south (canvas +y) face it.
        const dzdx = (grid[y][x + 1] - grid[y][x]) / cellM;
        const dzdy = (grid[y + 1][x] - grid[y][x]) / cellM;
        const shade = Math.max(-1, Math.min(1, (dzdx + dzdy) * 2));
        const i = (y * cells + x) * 4;
        const light = shade > 0;
        img.data[i] = light ? 255 : 30;
        img.data[i + 1] = light ? 255 : 41;
        img.data[i + 2] = light ? 255 : 59;
        img.data[i + 3] = Math.round(Math.abs(shade) * (light ? 0.4 : dark ? 0.6 : 0.42) * 255);
      }
    }
    sctx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(shadeCanvas, 0, 0, size, size);
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = dark ? 'rgba(148,163,184,0.45)' : 'rgba(120,98,70,0.4)';
    for (let level = 60; level < 260; level += 20) {
      for (let y = 0; y < cells; y++) {
        for (let x = 0; x < cells; x++) {
          const a = grid[y][x] >= level;
          if (a !== grid[y][x + 1] >= level) {
            ctx.beginPath();
            ctx.moveTo((x + 1) * cw, y * cw);
            ctx.lineTo((x + 1) * cw, (y + 1) * cw);
            ctx.stroke();
          }
          if (a !== grid[y + 1][x] >= level) {
            ctx.beginPath();
            ctx.moveTo(x * cw, (y + 1) * cw);
            ctx.lineTo((x + 1) * cw, (y + 1) * cw);
            ctx.stroke();
          }
        }
      }
    }
    ctx.restore();
    for (const f of this.data.park.features) {
      if (f.geometry.type !== 'Polygon') continue;
      path(f.geometry.coordinates[0] as [number, number][]);
      ctx.fillStyle = dark ? 'rgba(34,197,94,0.18)' : 'rgba(134,197,120,0.35)';
      ctx.fill();
    }
    ctx.setLineDash([8, 8]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = dark ? 'rgba(148,163,184,0.35)' : 'rgba(100,116,139,0.35)';
    for (const f of this.data.dong.features) {
      if (f.geometry.type !== 'Polygon') continue;
      path(f.geometry.coordinates[0] as [number, number][]);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.lineCap = 'round';
    for (const [fc, widthM, color] of [
      [this.data.roadMinor, 15, dark ? '#4b5563' : '#ffffff'],
      [this.data.roadMajor, 30, dark ? '#a16207' : '#f8d488'],
    ] as const) {
      for (const f of fc.features) {
        if (f.geometry.type !== 'LineString') continue;
        path(f.geometry.coordinates as [number, number][]);
        ctx.lineWidth = Math.max(2, widthM / metresPerPx);
        ctx.strokeStyle = color;
        ctx.stroke();
      }
    }
    return { url: canvas.toDataURL('image/png'), rectangle: Rectangle.fromDegrees(west, south, east, north), size };
  }

  private applyImagery(): void {
    const { on, opacity } = this.state.imagery;
    const basemap = this.state.basemap;
    const layers = this.viewer.imageryLayers;
    const wantGround = basemap === 'sample' || basemap === 'sample-dark';
    const dark = basemap === 'sample-dark';
    if (wantGround && this.groundDark !== dark) {
      if (this.groundLayer) layers.remove(this.groundLayer, true);
      const tex = this.groundTexture(dark);
      this.groundLayer = layers.addImageryProvider(
        new SingleTileImageryProvider({ url: tex.url, rectangle: tex.rectangle, tileWidth: tex.size, tileHeight: tex.size }),
      );
      this.groundDark = dark;
    }
    if (basemap === 'osm' && !this.osmLayer) {
      this.osmLayer = layers.addImageryProvider(new OpenStreetMapImageryProvider({ url: 'https://tile.openstreetmap.org/' }), 0);
    }
    if (this.groundLayer) {
      this.groundLayer.show = on && wantGround;
      this.groundLayer.alpha = opacity / 100;
    }
    if (this.osmLayer) {
      this.osmLayer.show = on && basemap === 'osm';
      this.osmLayer.alpha = opacity / 100;
    }
    this.viewer.scene.globe.baseColor = Color.fromCssColorString(dark ? '#111827' : basemap === 'none' ? '#e5e7eb' : '#9cc7d8');
    this.request();
  }

  private colorFor(b: BuildingEntity): Color {
    const alpha = this.state.buildings.opacity / 100;
    if (this.selected === b) return Color.fromCssColorString(PICK_COLOR).withAlpha(Math.max(alpha, 0.85));
    const css = b.props.builtYear === this.state.year ? NEW_COLOR : USE_COLORS[b.props.use] ?? '#e2e8f0';
    return Color.fromCssColorString(css).withAlpha(alpha);
  }

  private applyBuildings(): void {
    const { on } = this.state.buildings;
    for (const b of this.buildings) {
      const show = on && b.props.builtYear <= this.state.year;
      b.entity.show = show;
      const polygon = b.entity.polygon;
      if (!polygon) continue;
      const base = this.terrainBase(b.center[0], b.center[1]);
      polygon.height = new ConstantProperty(base);
      polygon.extrudedHeight = new ConstantProperty(base + b.props.heightM);
      polygon.material = new ColorMaterialProperty(this.colorFor(b));
    }
    if (this.selected && !this.selected.entity.show) this.select(null);
    this.request();
  }

  private applyBoundaries(): void {
    for (const e of this.boundaryEntities) e.show = this.state.boundaries.on;
    this.request();
  }

  update(next: Partial<Layers3D>): void {
    const prev = this.state;
    this.state = { ...prev, ...structuredClone(next) };
    const terrainChanged =
      next.terrain && (next.terrain.on !== prev.terrain.on || next.terrain.exaggeration !== prev.terrain.exaggeration);
    if (next.imagery || next.basemap) this.applyImagery();
    if (terrainChanged) this.viewer.terrainProvider = this.makeTerrain();
    if (next.buildings || next.year !== undefined || terrainChanged) this.applyBuildings();
    if (next.boundaries) this.applyBoundaries();
    if (next.year !== undefined) this.city?.setYear(next.year);
    if (terrainChanged) this.replay?.refresh();
  }

  /** Buildings visible for the selected year, newest first, for the side panel summary. */
  stats(): { total: number; newThisYear: number; byYear: { year: number; count: number }[] } {
    if (this.city) return this.city.stats();
    const visible = this.buildings.filter((b) => b.props.builtYear <= this.state.year);
    const byYear: { year: number; count: number }[] = [];
    for (let y = this.state.year; y >= YEAR_MAX - 6 && y >= 2019; y--) {
      byYear.push({ year: y, count: this.buildings.filter((b) => b.props.builtYear === y).length });
    }
    return { total: visible.length, newThisYear: visible.filter((b) => b.props.builtYear === this.state.year).length, byYear };
  }

  onSelect(handler: (s: SelectedFeature | null) => void): void {
    this.selectHandlers.push(handler);
  }

  private buildingOf(entity: unknown): BuildingEntity | undefined {
    return this.buildings.find((b) => b.entity === entity);
  }

  private onClick(position: Cartesian2): void {
    if (this.measuring) {
      const point = this.pickGround(position);
      if (point) this.addMeasurePoint(point);
      return;
    }
    if (this.replay) {
      this.onCall?.(this.replay.pick(position));
      return;
    }
    if (this.city) {
      const hit = this.city.select(position);
      // From far away several buildings are one block, so go there first.
      if (hit && !('id' in hit)) this.flyTo(hit.lon, hit.lat);
      const chosen = hit && 'id' in hit ? { layerId: 'building', layerName: '3D 건물', ...hit } : null;
      return this.selectHandlers.forEach((h) => h(chosen));
    }
    const picked = this.viewer.scene.pick(position);
    this.select(picked?.id ? this.buildingOf(picked.id) ?? null : null);
  }

  private select(b: BuildingEntity | null): void {
    const prev = this.selected;
    this.selected = b;
    for (const x of [prev, b]) {
      if (x?.entity.polygon) x.entity.polygon.material = new ColorMaterialProperty(this.colorFor(x));
    }
    this.request();
    const payload = b
      ? { layerId: 'building', layerName: '3D 건물', id: String(b.entity.id), properties: { ...b.props, baseM: Number(this.terrainBase(b.center[0], b.center[1]).toFixed(1)) } }
      : null;
    this.selectHandlers.forEach((h) => h(payload));
  }

  selectById(id: string): boolean {
    const b = this.buildings.find((x) => x.entity.id === id);
    if (!b || !b.entity.show) return false;
    this.select(b);
    this.flyTo(b.center[0], b.center[1], 520);
    return true;
  }

  /** Shows a recording; `onTick` runs whenever its time moves, `onCall` with the request clicked or -1. */
  openReplay(playing: Playing, onTick: () => void, onCall: (i: number) => void): Replay3D {
    this.select(null);
    const first = !this.replay;
    this.onCall = onCall;
    this.replay ??= new Replay3D(this.viewer, this.data, (lon, lat) => this.terrainBase(lon, lat), onTick);
    this.replay.load(playing);
    if (first) this.lookAtServer();
    return this.replay;
  }

  closeReplay(): void {
    this.replay?.destroy();
    this.replay = null;
    this.onCall = null;
  }

  /** Shows the city; `view` is where to look, or nothing for its first look. False when it was closed while loading. */
  async openCity(url: string, view: MapView2D | null, onReady: () => void): Promise<boolean> {
    this.select(null);
    this.closeCity();
    this.clearMeasure();
    const city = new City3D(this.viewer, this.state.year, onReady);
    this.city = city;
    if (view) this.setFromView(view);
    else city.overview();
    try {
      return await city.load(url);
    } catch (err) {
      if (this.city !== city) return false;
      this.closeCity();
      throw err;
    }
  }

  closeCity(): void {
    if (!this.city) return;
    this.clearMeasure();
    this.city.destroy();
    this.city = null;
  }

  private lookAtServer(): void {
    const { clientWidth, clientHeight } = this.viewer.scene.canvas;
    const upright = clientWidth < clientHeight;
    const low = clientHeight < 480;
    // Aims in front of the server, so that it and the waiting line stand above the panel.
    const [lon, lat] = toLonLat(AREA_SIZE_M / 2, AREA_SIZE_M / 2 - (upright ? 90 : low ? 10 : 130));
    this.viewer.camera.flyToBoundingSphere(new BoundingSphere(Cartesian3.fromDegrees(lon, lat, this.terrainBase(lon, lat) + 20), 1), {
      offset: new HeadingPitchRange(0, CesiumMath.toRadians(-32), upright || low ? 900 : 720),
      duration: 1.2,
    });
  }

  private pickGround(position: Cartesian2): Cartesian3 | undefined {
    const scene = this.viewer.scene;
    if (scene.pickPositionSupported) {
      const p = scene.pickPosition(position);
      if (p) return p;
    }
    const ray = this.viewer.camera.getPickRay(position);
    return (ray && scene.globe.pick(ray, scene)) || this.viewer.camera.pickEllipsoid(position) || undefined;
  }

  /**
   * Ground point under the screen centre: the point on the centre ray whose height equals the sample terrain
   * there (bisection). Using the same terrain function as setFromView makes 2D -> 3D -> 2D return to the
   * same centre, and avoids pickPosition, whose depth buffer still holds the previous frame after a move.
   */
  private centerTarget(): Cartesian3 | undefined {
    const scene = this.viewer.scene;
    const camera = this.viewer.camera;
    const centre = new Cartesian2(scene.canvas.clientWidth / 2, scene.canvas.clientHeight / 2);
    const ray = camera.getPickRay(centre);
    const onEllipsoid = camera.pickEllipsoid(centre);
    if (!ray || !onEllipsoid) return undefined;
    const ellipsoid = scene.globe.ellipsoid;
    const gap = (t: number) => {
      const point = Ray.getPoint(ray, t);
      const c = ellipsoid.cartesianToCartographic(point);
      return c ? c.height - this.terrainBase(CesiumMath.toDegrees(c.longitude), CesiumMath.toDegrees(c.latitude)) : -1;
    };
    let lo = 0;
    let hi = Cartesian3.distance(ray.origin, onEllipsoid) * 1.05;
    if (gap(hi) > 0) return onEllipsoid;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (gap(mid) > 0) lo = mid;
      else hi = mid;
    }
    return Ray.getPoint(ray, (lo + hi) / 2);
  }

  /** Places the 3D camera to match a 2D view (same centre, heading and ground coverage). */
  setFromView(view: MapView2D): void {
    const camera = this.viewer.camera;
    camera.cancelFlight();
    const fovy = (camera.frustum as PerspectiveFrustum).fovy ?? CesiumMath.toRadians(60);
    const cam = viewToCamera(view, Math.max(200, this.viewer.scene.canvas.clientHeight), fovy, DEFAULT_PITCH);
    const target = Cartesian3.fromDegrees(cam.lon, cam.lat, this.terrainBase(cam.lon, cam.lat));
    camera.lookAt(target, new HeadingPitchRange(cam.heading, cam.pitch, cam.range));
    camera.lookAtTransform(Matrix4.IDENTITY);
    this.request();
  }

  /** Reads back the view to hand to the 2D map. */
  getView(): MapView2D {
    const camera = this.viewer.camera;
    const fovy = (camera.frustum as PerspectiveFrustum).fovy ?? CesiumMath.toRadians(60);
    const height = Math.max(200, this.viewer.scene.canvas.clientHeight);
    const target = this.centerTarget();
    let lon: number;
    let lat: number;
    let range: number;
    if (target) {
      const c = Cartographic.fromCartesian(target);
      lon = CesiumMath.toDegrees(c.longitude);
      lat = CesiumMath.toDegrees(c.latitude);
      range = Cartesian3.distance(camera.positionWC, target);
    } else {
      const c = camera.positionCartographic;
      lon = CesiumMath.toDegrees(c.longitude);
      lat = CesiumMath.toDegrees(c.latitude);
      range = c.height;
    }
    return cameraToView({ lon, lat, range, heading: camera.heading, pitch: camera.pitch }, height, fovy);
  }

  flyTo(lon: number, lat: number, range = 900): void {
    const target = Cartesian3.fromDegrees(lon, lat, this.terrainBase(lon, lat));
    const heading = this.viewer.camera.heading;
    this.viewer.camera.flyToBoundingSphere(new BoundingSphere(target, 1), {
      offset: new HeadingPitchRange(heading, DEFAULT_PITCH, range),
      duration: 0.9,
    });
  }


  zoomBy(direction: 1 | -1): void {
    const camera = this.viewer.camera;
    const target = this.centerTarget();
    const range = target ? Cartesian3.distance(camera.positionWC, target) : camera.positionCartographic.height;
    if (direction > 0) camera.zoomIn(range * 0.35);
    else camera.zoomOut(range * 0.5);
    this.request();
  }

  resetNorth(): void {
    const camera = this.viewer.camera;
    const target = this.centerTarget();
    if (!target) return;
    const range = Cartesian3.distance(camera.positionWC, target);
    camera.flyToBoundingSphere(new BoundingSphere(target, 1), {
      offset: new HeadingPitchRange(0, camera.pitch, range),
      duration: 0.6,
    });
  }

  startMeasure(onMeasure: (text: string, done: boolean) => void): void {
    this.clearMeasure();
    this.measuring = true;
    this.onMeasure = onMeasure;
    this.viewer.scene.canvas.style.cursor = 'crosshair';
    this.measureLine = this.viewer.entities.add({
      polyline: {
        positions: new CallbackProperty(() => this.measurePoints, false),
        width: 3,
        material: Color.fromCssColorString('#f43f5e'),
        depthFailMaterial: Color.fromCssColorString('#f43f5e').withAlpha(0.5),
      },
    });
  }

  private addMeasurePoint(p: Cartesian3): void {
    this.measurePoints = [...this.measurePoints, p];
    const total = this.measurePoints.reduce((sum, cur, i, arr) => (i === 0 ? 0 : sum + Cartesian3.distance(arr[i - 1], cur)), 0);
    const text = this.measurePoints.length < 2 ? '시작점' : formatLength(total);
    this.measureEntities.push(
      this.viewer.entities.add({
        position: p,
        point: { pixelSize: 9, color: Color.fromCssColorString('#f43f5e'), outlineColor: Color.WHITE, outlineWidth: 2, disableDepthTestDistance: Number.POSITIVE_INFINITY },
        label: {
          text,
          font: '600 13px Pretendard, system-ui, sans-serif',
          fillColor: Color.WHITE,
          showBackground: true,
          backgroundColor: Color.fromCssColorString('#0f172a').withAlpha(0.85),
          pixelOffset: new Cartesian2(0, -20),
          verticalOrigin: VerticalOrigin.BOTTOM,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      }),
    );
    this.onMeasure?.(text, false);
    this.request();
  }

  private finishMeasure(): void {
    if (!this.measuring) return;
    this.measuring = false;
    this.viewer.scene.canvas.style.cursor = '';
    const total = this.measurePoints.reduce((sum, cur, i, arr) => (i === 0 ? 0 : sum + Cartesian3.distance(arr[i - 1], cur)), 0);
    this.onMeasure?.(this.measurePoints.length >= 2 ? formatLength(total) : '', true);
  }

  stopMeasure(): void {
    this.finishMeasure();
  }

  clearMeasure(): void {
    this.measuring = false;
    this.viewer.scene.canvas.style.cursor = '';
    for (const e of this.measureEntities) this.viewer.entities.remove(e);
    if (this.measureLine) this.viewer.entities.remove(this.measureLine);
    this.measureEntities = [];
    this.measureLine = null;
    this.measurePoints = [];
    this.request();
  }

  onMoveEnd(handler: () => void): void {
    this.viewer.camera.moveEnd.addEventListener(handler);
    // Terrain tiles change what the centre ray hits; report again once loading settles.
    this.viewer.scene.globe.tileLoadProgressEvent.addEventListener((queued: number) => {
      if (queued === 0) handler();
    });
  }

  resize(): void {
    this.viewer.resize();
    this.request();
  }
}
