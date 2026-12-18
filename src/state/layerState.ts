import type { SampleData } from '../geo/sampleData';

export type LayerSource = Exclude<keyof SampleData, 'places'>;
export type GeometryKind = 'point' | 'line' | 'polygon';

export interface LayerDef {
  id: string;
  name: string;
  category: CategoryId;
  geometry: GeometryKind;
  source: LayerSource;
  color: string;
  defaultOn: boolean;
}
export type CategoryId = 'transport' | 'building' | 'land';

export const CATEGORIES: { id: CategoryId; name: string }[] = [
  { id: 'transport', name: '교통' },
  { id: 'building', name: '건물·시설' },
  { id: 'land', name: '국토·환경' },
];

export const LAYERS: LayerDef[] = [
  { id: 'road-major', name: '도로 중심선(대로)', category: 'transport', geometry: 'line', source: 'roadMajor', color: '#f59e0b', defaultOn: true },
  { id: 'road-minor', name: '도로 중심선(중로)', category: 'transport', geometry: 'line', source: 'roadMinor', color: '#fcd34d', defaultOn: false },
  { id: 'bus-stop', name: '버스정류장', category: 'transport', geometry: 'point', source: 'busStop', color: '#22d3ee', defaultOn: false },
  { id: 'building', name: '건물', category: 'building', geometry: 'polygon', source: 'building', color: '#a5b4fc', defaultOn: true },
  { id: 'cctv', name: 'CCTV', category: 'building', geometry: 'point', source: 'cctv', color: '#fb7185', defaultOn: false },
  { id: 'hydrant', name: '소화전', category: 'building', geometry: 'point', source: 'hydrant', color: '#f97316', defaultOn: false },
  { id: 'park', name: '공원', category: 'land', geometry: 'polygon', source: 'park', color: '#34d399', defaultOn: true },
  { id: 'gu', name: '행정경계(구)', category: 'land', geometry: 'polygon', source: 'gu', color: '#38bdf8', defaultOn: true },
  { id: 'dong', name: '행정경계(동)', category: 'land', geometry: 'polygon', source: 'dong', color: '#7dd3fc', defaultOn: false },
];

export interface LayerState {
  id: string;
  visible: boolean;
  /** 0..100 */
  opacity: number;
}

/** Ordered top-most first, like the "selected layers" panel. */
export type LayerStack = LayerState[];

export function getDef(id: string): LayerDef {
  const def = LAYERS.find((l) => l.id === id);
  if (!def) throw new Error(`unknown layer ${id}`);
  return def;
}

export function initialStack(): LayerStack {
  // Points above lines above polygons, boundaries last so they never hide features.
  const rank: Record<GeometryKind, number> = { point: 0, line: 1, polygon: 2 };
  return [...LAYERS]
    .sort((a, b) => rank[a.geometry] - rank[b.geometry] || LAYERS.indexOf(a) - LAYERS.indexOf(b))
    .map((l) => ({ id: l.id, visible: l.defaultOn, opacity: l.geometry === 'polygon' && l.id !== 'building' ? 70 : 100 }));
}

export function setVisible(stack: LayerStack, id: string, visible: boolean): LayerStack {
  return stack.map((s) => (s.id === id ? { ...s, visible } : s));
}

export function setAllVisible(stack: LayerStack, visible: boolean, ids?: string[]): LayerStack {
  return stack.map((s) => (!ids || ids.includes(s.id) ? { ...s, visible } : s));
}

export function setOpacity(stack: LayerStack, id: string, opacity: number): LayerStack {
  const value = Math.round(Math.min(100, Math.max(0, opacity)));
  return stack.map((s) => (s.id === id ? { ...s, opacity: value } : s));
}

/** Moves a layer one step up (towards the top) or down among the visible layers. */
export function moveLayer(stack: LayerStack, id: string, direction: 'up' | 'down'): LayerStack {
  const visible = stack.filter((s) => s.visible);
  const vi = visible.findIndex((s) => s.id === id);
  const swapWith = direction === 'up' ? vi - 1 : vi + 1;
  if (vi < 0 || swapWith < 0 || swapWith >= visible.length) return stack;
  const a = stack.findIndex((s) => s.id === id);
  const b = stack.findIndex((s) => s.id === visible[swapWith].id);
  const next = [...stack];
  [next[a], next[b]] = [next[b], next[a]];
  return next;
}

/** z-index for OpenLayers: top-most layer gets the highest value. */
export function zIndexOf(stack: LayerStack, id: string): number {
  return stack.length - stack.findIndex((s) => s.id === id);
}

/** Compact text form for links and saved maps: "id.v.opacity" joined by "~", in stack order. */
export function serializeStack(stack: LayerStack): string {
  return stack.map((s) => `${s.id}.${s.visible ? 1 : 0}.${s.opacity}`).join('~');
}

/** Restores a stack, ignoring unknown ids and appending layers missing from the text. */
export function parseStack(text: string | null | undefined): LayerStack {
  const base = initialStack();
  if (!text) return base;
  const seen = new Set<string>();
  const parsed: LayerStack = [];
  for (const part of text.split('~')) {
    const [id, v, o] = part.split('.');
    if (!id || seen.has(id) || !LAYERS.some((l) => l.id === id)) continue;
    const opacity = Number(o);
    parsed.push({ id, visible: v === '1', opacity: Number.isFinite(opacity) ? Math.min(100, Math.max(0, Math.round(opacity))) : 100 });
    seen.add(id);
  }
  return [...parsed, ...base.filter((s) => !seen.has(s.id))];
}
