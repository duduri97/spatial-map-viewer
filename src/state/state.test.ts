import { describe, expect, it } from 'vitest';
import {
  LAYERS,
  initialStack,
  moveLayer,
  parseStack,
  serializeStack,
  setAllVisible,
  setOpacity,
  setVisible,
  zIndexOf,
} from './layerState';
import { decodeHash, deleteMap, encodeHash, loadSavedMaps, saveMap, type ViewState } from './viewState';

describe('layer stack', () => {
  it('starts with every layer once, points above polygons', () => {
    const s = initialStack();
    expect(s.map((l) => l.id).sort()).toEqual(LAYERS.map((l) => l.id).sort());
    expect(s.findIndex((l) => l.id === 'cctv')).toBeLessThan(s.findIndex((l) => l.id === 'gu'));
    expect(zIndexOf(s, s[0].id)).toBe(s.length);
  });

  it('toggles visibility and clamps opacity', () => {
    let s = setVisible(initialStack(), 'cctv', true);
    expect(s.find((l) => l.id === 'cctv')?.visible).toBe(true);
    s = setOpacity(s, 'cctv', 140);
    expect(s.find((l) => l.id === 'cctv')?.opacity).toBe(100);
    s = setOpacity(s, 'cctv', -3);
    expect(s.find((l) => l.id === 'cctv')?.opacity).toBe(0);
    s = setAllVisible(s, false);
    expect(s.every((l) => !l.visible)).toBe(true);
    s = setAllVisible(s, true, ['gu', 'dong']);
    expect(s.filter((l) => l.visible).map((l) => l.id).sort()).toEqual(['dong', 'gu']);
  });

  it('moves a layer among visible layers only', () => {
    const s = setAllVisible(setAllVisible(initialStack(), false), true, ['building', 'park', 'gu']);
    const order = (st: typeof s) => st.filter((l) => l.visible).map((l) => l.id);
    expect(order(s)).toEqual(['building', 'park', 'gu']);
    const up = moveLayer(s, 'park', 'up');
    expect(order(up)).toEqual(['park', 'building', 'gu']);
    expect(moveLayer(up, 'park', 'up')).toBe(up);
    expect(order(moveLayer(s, 'park', 'down'))).toEqual(['building', 'gu', 'park']);
    expect(moveLayer(s, 'cctv', 'up')).toBe(s);
  });

  it('serializes and restores, dropping unknown ids', () => {
    const s = setOpacity(moveLayer(initialStack(), 'park', 'up'), 'park', 35);
    expect(parseStack(serializeStack(s))).toEqual(s);
    const restored = parseStack('gu.1.50~evil.1.100~gu.0.10');
    expect(restored[0]).toEqual({ id: 'gu', visible: true, opacity: 50 });
    expect(restored).toHaveLength(LAYERS.length);
    expect(parseStack('')).toEqual(initialStack());
  });
});

describe('view state', () => {
  const fallback: ViewState = { mode: '2d', lon: 126.97, lat: 37.55, zoom: 14, stack: initialStack(), year: 2025 };

  it('round-trips through the URL hash', () => {
    const state: ViewState = { ...fallback, mode: '3d', zoom: 16.5, year: 2022, stack: setVisible(initialStack(), 'cctv', true) };
    const decoded = decodeHash(encodeHash(state), fallback);
    expect(decoded.mode).toBe('3d');
    expect(decoded.zoom).toBe(16.5);
    expect(decoded.year).toBe(2022);
    expect(decoded.stack).toEqual(state.stack);
  });

  it('keeps the recording being replayed, in 3D only', () => {
    const hash = encodeHash({ ...fallback, mode: '3d', replay: 'day' });
    expect(decodeHash(hash, fallback).replay).toBe('day');
    expect(decodeHash(hash.replace('m=3d', 'm=2d'), fallback).replay).toBeUndefined();
    expect(decodeHash('#m=3d&r=other', fallback).replay).toBeUndefined();
  });

  it('falls back on invalid values', () => {
    const d = decodeHash('#m=x&c=999,abc&z=99&y=1800', fallback);
    expect(d).toEqual(fallback);
  });

  it('keeps the default centre when the hash is empty or half filled', () => {
    expect(decodeHash('', fallback)).toEqual(fallback);
    expect(decodeHash('#c=,', fallback).lon).toBe(fallback.lon);
    expect(decodeHash('#c=126.5', fallback).lat).toBe(fallback.lat);
    expect(decodeHash('#z=&y=', fallback).zoom).toBe(fallback.zoom);
  });

  it('saves, lists and deletes maps in storage', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    expect(loadSavedMaps(storage)).toEqual([]);
    const list = saveMap(storage, '  점검 구역  ', '#m=2d', new Date('2026-12-18T00:00:00Z'));
    expect(list[0].name).toBe('점검 구역');
    saveMap(storage, '', '#m=3d');
    const all = loadSavedMaps(storage);
    expect(all.map((m) => m.name)).toEqual(['이름 없는 맵', '점검 구역']);
    expect(deleteMap(storage, all[0].id).map((m) => m.name)).toEqual(['점검 구역']);
    mem.set('spatial-map-viewer:maps', '{broken');
    expect(loadSavedMaps(storage)).toEqual([]);
  });
});
