import OlMap from 'ol/Map';
import View from 'ol/View';
import Overlay from 'ol/Overlay';
import TileLayer from 'ol/layer/Tile';
import VectorLayer from 'ol/layer/Vector';
import OSM from 'ol/source/OSM';
import VectorSource from 'ol/source/Vector';
import GeoJSON from 'ol/format/GeoJSON';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import type Geometry from 'ol/geom/Geometry';
import type LineString from 'ol/geom/LineString';
import type Polygon from 'ol/geom/Polygon';
import Draw from 'ol/interaction/Draw';
import { defaults as defaultControls } from 'ol/control';
import { Circle as CircleStyle, Fill, Stroke, Style, Text, RegularShape } from 'ol/style';
import { fromLonLat, toLonLat } from 'ol/proj';
import { getArea, getLength } from 'ol/sphere';
import { unByKey } from 'ol/Observable';
import type { EventsKey } from 'ol/events';
import type { FeatureLike } from 'ol/Feature';

import { buildSampleData, type SampleData } from './geo/sampleData';
import { LAYERS, getDef, zIndexOf, type LayerDef, type LayerStack } from './state/layerState';
import type { MapView2D } from './geo/cameraMath';
import { formatArea, formatLength } from './geo/format';

export type BasemapId = 'sample' | 'sample-dark' | 'osm' | 'none';
export type MeasureKind = 'length' | 'area';
export type DrawKind = 'Point' | 'LineString' | 'Polygon';

export interface SelectedFeature {
  layerId: string;
  layerName: string;
  id: string;
  properties: Record<string, unknown>;
  /** Where it is, when the 2D map does not know it. */
  lon?: number;
  lat?: number;
}

const USE_COLORS: Record<string, string> = { 주거: '#93c5fd', 상업: '#fbbf24', 업무: '#c4b5fd', 공공: '#6ee7b7' };

function hexToRgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function styleFor(def: LayerDef): (feature: FeatureLike, resolution: number) => Style | Style[] {
  const cache = new Map<string, Style>();
  const cached = (key: string, make: () => Style) => {
    let s = cache.get(key);
    if (!s) {
      s = make();
      cache.set(key, s);
    }
    return s;
  };
  switch (def.id) {
    case 'gu':
      return (f, res) => {
        const base = cached('line', () => new Style({ stroke: new Stroke({ color: def.color, width: 2.4, lineDash: [10, 6] }), fill: new Fill({ color: 'rgba(56,189,248,0.04)' }) }));
        if (res > 30) return base;
        return [base, new Style({ text: new Text({ text: String(f.get('name')), font: '700 15px Pretendard, system-ui, sans-serif', fill: new Fill({ color: '#0c4a6e' }), stroke: new Stroke({ color: 'rgba(255,255,255,0.9)', width: 4 }) }) })];
      };
    case 'dong':
      return (f, res) => {
        const base = cached('line', () => new Style({ stroke: new Stroke({ color: def.color, width: 1.2, lineDash: [4, 4] }) }));
        if (res > 4) return base;
        return [base, new Style({ text: new Text({ text: String(f.get('name')), font: '600 12px Pretendard, system-ui, sans-serif', fill: new Fill({ color: '#075985' }), stroke: new Stroke({ color: 'rgba(255,255,255,0.85)', width: 3 }), offsetY: -40 }) })];
      };
    case 'building':
      return (f) => {
        const use = String(f.get('use'));
        return cached(use, () => new Style({ fill: new Fill({ color: hexToRgba(USE_COLORS[use] ?? def.color, 0.75) }), stroke: new Stroke({ color: '#334155', width: 0.8 }) }));
      };
    case 'park':
      return () => cached('p', () => new Style({ fill: new Fill({ color: 'rgba(52,211,153,0.28)' }), stroke: new Stroke({ color: '#059669', width: 1.2 }) }));
    case 'road-major':
    case 'road-minor':
      return (_f, res) => {
        const width = Math.max(1.5, (def.id === 'road-major' ? 30 : 15) / res);
        return cached(`r${Math.round(width)}`, () => new Style({ stroke: new Stroke({ color: hexToRgba(def.color, 0.85), width: Math.min(width, 26), lineCap: 'butt' }) }));
      };
    case 'cctv':
      return () => cached('c', () => new Style({ image: new RegularShape({ points: 3, radius: 7, fill: new Fill({ color: def.color }), stroke: new Stroke({ color: '#fff', width: 1.5 }) }) }));
    default:
      return () => cached('pt', () => new Style({ image: new CircleStyle({ radius: 5, fill: new Fill({ color: def.color }), stroke: new Stroke({ color: '#fff', width: 1.5 }) }) }));
  }
}

const HIGHLIGHT = [
  new Style({ stroke: new Stroke({ color: 'rgba(255,255,255,0.95)', width: 7 }), image: new CircleStyle({ radius: 11, stroke: new Stroke({ color: '#fff', width: 4 }) }) }),
  new Style({ stroke: new Stroke({ color: '#4f46e5', width: 3 }), fill: new Fill({ color: 'rgba(79,70,229,0.22)' }), image: new CircleStyle({ radius: 9, stroke: new Stroke({ color: '#4f46e5', width: 3 }) }) }),
];
const MARKER = new Style({
  image: new CircleStyle({ radius: 8, fill: new Fill({ color: '#ea4335' }), stroke: new Stroke({ color: '#fff', width: 3 }) }),
});
const SKETCH = new Style({
  stroke: new Stroke({ color: '#f43f5e', width: 2.5, lineDash: [8, 5] }),
  fill: new Fill({ color: 'rgba(244,63,94,0.12)' }),
  image: new CircleStyle({ radius: 5, fill: new Fill({ color: '#f43f5e' }), stroke: new Stroke({ color: '#fff', width: 2 }) }),
});
const MEMO = new Style({
  stroke: new Stroke({ color: '#8b5cf6', width: 3 }),
  fill: new Fill({ color: 'rgba(139,92,246,0.18)' }),
  image: new CircleStyle({ radius: 7, fill: new Fill({ color: '#8b5cf6' }), stroke: new Stroke({ color: '#fff', width: 2 }) }),
});

export class Map2D {
  readonly map: OlMap;
  readonly data: SampleData;
  private readonly layers = new Map<string, VectorLayer<VectorSource>>();
  private readonly baseLayer: TileLayer<OSM>;
  private readonly landLayer: VectorLayer<VectorSource>;
  private landDark = false;
  private readonly highlightSource = new VectorSource();
  private readonly markerSource = new VectorSource();
  private readonly drawSource = new VectorSource();
  private interaction: Draw | null = null;
  private overlays: Overlay[] = [];
  private selectHandlers: ((s: SelectedFeature | null) => void)[] = [];
  private readonly target: HTMLElement;

  constructor(target: HTMLElement, view: MapView2D & { zoom?: number }) {
    this.target = target;
    this.data = buildSampleData();
    const format = new GeoJSON({ featureProjection: 'EPSG:3857' });
    this.baseLayer = new TileLayer({ source: new OSM(), className: 'base-osm', zIndex: -2, visible: false });
    const landLight = new Style({ fill: new Fill({ color: '#f5f3ee' }), stroke: new Stroke({ color: '#c9d8e2', width: 3 }) });
    const landDark = new Style({ fill: new Fill({ color: '#2a2f3b' }), stroke: new Stroke({ color: '#3d4a60', width: 3 }) });
    this.landLayer = new VectorLayer({
      source: new VectorSource({ features: format.readFeatures(this.data.land) }),
      style: () => (this.landDark ? landDark : landLight),
      zIndex: -1,
    });

    for (const def of LAYERS) {
      const source = new VectorSource({ features: format.readFeatures(this.data[def.source]) });
      source.forEachFeature((f) => f.set('__layer', def.id));
      const layer = new VectorLayer({ source, style: styleFor(def), properties: { layerId: def.id }, declutter: def.id === 'gu' || def.id === 'dong' ? 'labels' : false });
      this.layers.set(def.id, layer);
    }

    const highlight = new VectorLayer({ source: this.highlightSource, style: HIGHLIGHT, zIndex: 1000 });
    const markers = new VectorLayer({ source: this.markerSource, style: MARKER, zIndex: 1001 });
    const drawings = new VectorLayer({ source: this.drawSource, style: (f) => (f.get('kind') === 'memo' ? MEMO : SKETCH), zIndex: 999 });

    this.map = new OlMap({
      target,
      layers: [this.baseLayer, this.landLayer, ...this.layers.values(), drawings, highlight, markers],
      controls: defaultControls({ zoom: false, rotate: false, attribution: false }),
      view: new View({
        center: fromLonLat([view.lon, view.lat]),
        zoom: view.zoom ?? 15,
        rotation: view.rotation,
        minZoom: 8,
        maxZoom: 20,
        constrainResolution: false,
      }),
    });

    this.map.on('singleclick', (evt) => {
      if (this.interaction) return;
      let picked: Feature<Geometry> | null = null;
      this.map.forEachFeatureAtPixel(
        evt.pixel,
        (f, layer) => {
          if (!layer || !layer.get('layerId')) return false;
          picked = f as Feature<Geometry>;
          return true;
        },
        { hitTolerance: 4 },
      );
      this.select(picked);
    });
    this.map.on('pointermove', (evt) => {
      if (evt.dragging || this.interaction) return;
      const hit = this.map.hasFeatureAtPixel(evt.pixel, { layerFilter: (l) => Boolean(l.get('layerId')), hitTolerance: 4 });
      this.target.style.cursor = hit ? 'pointer' : '';
    });
  }

  private get viewport(): HTMLElement {
    return this.map.getViewport() as HTMLElement;
  }

  layerSource(id: string): VectorSource {
    const layer = this.layers.get(id);
    if (!layer) throw new Error(`unknown layer ${id}`);
    return layer.getSource() as VectorSource;
  }

  applyStack(stack: LayerStack): void {
    for (const s of stack) {
      const layer = this.layers.get(s.id);
      if (!layer) continue;
      layer.setVisible(s.visible);
      layer.setOpacity(s.opacity / 100);
      layer.setZIndex(zIndexOf(stack, s.id));
    }
    // Drop the highlight when the selected feature's layer is turned off.
    const current = this.highlightSource.getFeatures()[0];
    if (current && !stack.find((s) => s.id === current.get('__layer'))?.visible) this.select(null);
  }

  /** 'sample' = generated island on a sea colour (default), 'osm' = real-world reference tiles. */
  setBasemap(id: BasemapId): void {
    this.baseLayer.setVisible(id === 'osm');
    this.landLayer.setVisible(id === 'sample' || id === 'sample-dark');
    this.landDark = id === 'sample-dark';
    this.landLayer.changed();
    this.target.dataset.basemap = id;
  }

  getView(): MapView2D & { zoom: number } {
    const view = this.map.getView();
    const [lon, lat] = toLonLat(view.getCenter() ?? [0, 0]);
    return { lon, lat, resolution: view.getResolution() ?? 1, rotation: view.getRotation(), zoom: view.getZoom() ?? 15 };
  }

  setView(v: MapView2D, animate = false): void {
    const view = this.map.getView();
    const center = fromLonLat([v.lon, v.lat]);
    if (animate) view.animate({ center, resolution: v.resolution, rotation: v.rotation, duration: 450 });
    else {
      view.setCenter(center);
      view.setResolution(v.resolution);
      view.setRotation(v.rotation);
    }
  }

  zoomBy(delta: number): void {
    const view = this.map.getView();
    view.animate({ zoom: (view.getZoom() ?? 15) + delta, duration: 220 });
  }

  setZoom(zoom: number): void {
    this.map.getView().setZoom(zoom);
  }

  resetNorth(): void {
    this.map.getView().animate({ rotation: 0, duration: 250 });
  }

  flyTo(lon: number, lat: number, zoom = 17, mark = true): void {
    this.markerSource.clear();
    if (mark) this.markerSource.addFeature(new Feature(new Point(fromLonLat([lon, lat]))));
    this.map.getView().animate({ center: fromLonLat([lon, lat]), zoom, duration: 600 });
  }

  /** Finds a feature by id across all layers (for search results). */
  findFeature(id: string): Feature<Geometry> | null {
    for (const layer of this.layers.values()) {
      const f = (layer.getSource() as VectorSource).getFeatureById(id);
      if (f) return f as Feature<Geometry>;
    }
    return null;
  }

  zoomToFeature(f: Feature<Geometry>): void {
    const geom = f.getGeometry();
    if (!geom) return;
    this.markerSource.clear();
    this.map.getView().fit(geom.getExtent(), { maxZoom: 18, padding: [120, 120, 120, 120], duration: 600 });
    this.select(f);
  }

  onSelect(handler: (s: SelectedFeature | null) => void): void {
    this.selectHandlers.push(handler);
  }

  select(f: Feature<Geometry> | null): void {
    this.highlightSource.clear();
    if (!f) {
      this.selectHandlers.forEach((h) => h(null));
      return;
    }
    const clone = f.clone();
    clone.set('__layer', f.get('__layer'));
    this.highlightSource.addFeature(clone);
    const layerId = String(f.get('__layer'));
    const { geometry: _g, __layer: _l, ...properties } = f.getProperties();
    void _g;
    void _l;
    const payload: SelectedFeature = { layerId, layerName: getDef(layerId).name, id: String(f.getId()), properties };
    this.selectHandlers.forEach((h) => h(payload));
  }

  /** Features of a layer intersecting the current view extent. */
  featuresInView(id: string): Feature<Geometry>[] {
    const extent = this.map.getView().calculateExtent(this.map.getSize());
    return this.layerSource(id).getFeaturesInExtent(extent) as Feature<Geometry>[];
  }

  stopInteraction(): void {
    if (this.interaction) {
      this.map.removeInteraction(this.interaction);
      this.interaction = null;
    }
    this.target.classList.remove('is-drawing');
  }

  startMeasure(kind: MeasureKind, onDone?: (text: string) => void): void {
    this.stopInteraction();
    const draw = new Draw({ source: this.drawSource, type: kind === 'length' ? 'LineString' : 'Polygon', style: SKETCH });
    const tipEl = document.createElement('div');
    tipEl.className = 'measure-tip is-live';
    const tip = new Overlay({ element: tipEl, offset: [0, -14], positioning: 'bottom-center', stopEvent: false });
    this.map.addOverlay(tip);
    let listener: EventsKey | undefined;
    const text = (geom: Geometry) =>
      kind === 'length'
        ? formatLength(getLength(geom, { projection: 'EPSG:3857' }))
        : formatArea(getArea(geom, { projection: 'EPSG:3857' }));
    draw.on('drawstart', (evt) => {
      const geom = evt.feature.getGeometry() as LineString | Polygon;
      listener = geom.on('change', () => {
        tipEl.textContent = text(geom);
        const anchor = kind === 'length' ? (geom as LineString).getLastCoordinate() : (geom as Polygon).getInteriorPoint().getCoordinates();
        tip.setPosition(anchor);
      });
    });
    draw.on('drawend', (evt) => {
      if (listener) unByKey(listener);
      const geom = evt.feature.getGeometry() as Geometry;
      const label = text(geom);
      evt.feature.set('kind', 'measure');
      tipEl.textContent = label;
      tipEl.classList.remove('is-live');
      this.overlays.push(tip);
      onDone?.(label);
      // Keep measuring: the next sketch gets a fresh tooltip.
      this.startMeasure(kind, onDone);
    });
    this.interaction = draw;
    this.map.addInteraction(draw);
    this.target.classList.add('is-drawing');
  }

  startDraw(kind: DrawKind): void {
    this.stopInteraction();
    const draw = new Draw({ source: this.drawSource, type: kind, style: MEMO });
    draw.on('drawend', (evt) => evt.feature.set('kind', 'memo'));
    this.interaction = draw;
    this.map.addInteraction(draw);
    this.target.classList.add('is-drawing');
  }

  /** Removes the last vertex of the sketch, or cancels it when nothing is left. */
  undoLastPoint(): void {
    this.interaction?.removeLastPoint();
  }

  clearDrawings(): void {
    this.stopInteraction();
    this.drawSource.clear();
    this.overlays.forEach((o) => this.map.removeOverlay(o));
    this.overlays = [];
    this.map.getOverlays().getArray().slice().forEach((o) => {
      if (o.getElement()?.classList.contains('measure-tip')) this.map.removeOverlay(o);
    });
    this.markerSource.clear();
  }

  drawingCount(): number {
    return this.drawSource.getFeatures().length;
  }

  /** Composites the visible canvases into one PNG (CSS filters on the base map are not baked in). */
  exportPng(): Promise<Blob | null> {
    return new Promise((resolve) => {
      this.map.once('rendercomplete', () => {
        const size = this.map.getSize();
        if (!size) return resolve(null);
        const out = document.createElement('canvas');
        const ratio = window.devicePixelRatio || 1;
        out.width = Math.round(size[0] * ratio);
        out.height = Math.round(size[1] * ratio);
        const ctx = out.getContext('2d');
        if (!ctx) return resolve(null);
        ctx.fillStyle = '#f1f5f9';
        ctx.fillRect(0, 0, out.width, out.height);
        this.viewport.querySelectorAll<HTMLCanvasElement>('.ol-layer canvas, canvas.ol-layer').forEach((canvas) => {
          if (canvas.width === 0) return;
          const parent = canvas.parentElement as HTMLElement | null;
          ctx.globalAlpha = Number(parent?.style.opacity || canvas.style.opacity || 1);
          const m = canvas.style.transform.match(/^matrix\(([^)]*)\)$/);
          if (m) {
            const [a, b, c, d, e, f] = m[1].split(',').map(Number);
            ctx.setTransform(a, b, c, d, e, f);
          } else {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
          }
          ctx.drawImage(canvas, 0, 0);
        });
        ctx.globalAlpha = 1;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        try {
          out.toBlob((blob) => resolve(blob), 'image/png');
        } catch {
          resolve(null);
        }
      });
      this.map.renderSync();
    });
  }

  updateSize(): void {
    this.map.updateSize();
  }
}
