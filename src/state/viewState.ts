import { parseStack, serializeStack, type LayerStack } from './layerState';
import type { RecordKey } from '../replay/replay';
import { YEAR_MAX, YEAR_MIN } from '../geo/sampleData';

export type ViewMode = '2d' | '3d';

export interface ViewState {
  mode: ViewMode;
  lon: number;
  lat: number;
  zoom: number;
  stack: LayerStack;
  year: number;
  /** A recording being replayed over the 3D city. */
  replay?: RecordKey;
  /** The city of 100,000 buildings instead of the sample city. */
  city?: boolean;
}

/** Share link hash: #m=2d&c=125.62,36.21&z=15.2&y=2025&l=... */
export function encodeHash(state: ViewState): string {
  const p = new URLSearchParams();
  p.set('m', state.mode);
  p.set('c', `${state.lon.toFixed(5)},${state.lat.toFixed(5)}`);
  p.set('z', state.zoom.toFixed(2));
  p.set('y', String(state.year));
  p.set('l', serializeStack(state.stack));
  if (state.mode === '3d' && state.replay) p.set('r', state.replay);
  if (state.mode === '3d' && state.city) p.set('city', '1');
  return `#${p.toString()}`;
}

export function decodeHash(hash: string, fallback: ViewState): ViewState {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  // Number('') is 0, so empty parts must be rejected before converting.
  const num = (text: string | null | undefined) => (text && text.trim() !== '' ? Number(text) : Number.NaN);
  const parts = (p.get('c') ?? '').split(',');
  const lon = num(parts[0]);
  const lat = num(parts[1]);
  const centerOk = parts.length === 2 && Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 85;
  const zoom = num(p.get('z'));
  const year = num(p.get('y'));
  return {
    mode: p.get('m') === '3d' ? '3d' : '2d',
    lon: centerOk ? lon : fallback.lon,
    lat: centerOk ? lat : fallback.lat,
    zoom: Number.isFinite(zoom) && zoom >= 3 && zoom <= 21 ? zoom : fallback.zoom,
    year: Number.isInteger(year) && year >= YEAR_MIN && year <= YEAR_MAX ? year : fallback.year,
    replay: p.get('m') === '3d' && (p.get('r') === 'pool' || p.get('r') === 'day') ? (p.get('r') as RecordKey) : undefined,
    city: p.get('m') === '3d' && p.get('city') === '1' ? true : undefined,
    stack: p.has('l') ? parseStack(p.get('l')) : fallback.stack,
  };
}

export interface SavedMap {
  id: string;
  name: string;
  savedAt: string;
  hash: string;
}

const KEY = 'spatial-map-viewer:maps';
const MAX_SAVED = 12;

export function loadSavedMaps(storage: Pick<Storage, 'getItem'>): SavedMap[] {
  try {
    const raw = JSON.parse(storage.getItem(KEY) ?? '[]');
    return Array.isArray(raw)
      ? raw.filter((m): m is SavedMap => m && typeof m.id === 'string' && typeof m.name === 'string' && typeof m.hash === 'string').slice(0, MAX_SAVED)
      : [];
  } catch {
    return [];
  }
}

export function saveMap(storage: Pick<Storage, 'getItem' | 'setItem'>, name: string, hash: string, now = new Date()): SavedMap[] {
  const list = loadSavedMaps(storage);
  const entry: SavedMap = {
    id: `${now.getTime().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`,
    name: name.trim().slice(0, 40) || '이름 없는 맵',
    savedAt: now.toISOString(),
    hash,
  };
  const next = [entry, ...list].slice(0, MAX_SAVED);
  storage.setItem(KEY, JSON.stringify(next));
  return next;
}

export function deleteMap(storage: Pick<Storage, 'getItem' | 'setItem'>, id: string): SavedMap[] {
  const next = loadSavedMaps(storage).filter((m) => m.id !== id);
  storage.setItem(KEY, JSON.stringify(next));
  return next;
}
