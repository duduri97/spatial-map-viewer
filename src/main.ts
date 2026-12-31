import 'ol/ol.css';
import './styles.css';

// Close the shared "other demos" menu on outside click or Escape.
const demoMenu = document.getElementById('d-menu') as HTMLDetailsElement | null;
if (demoMenu) {
  document.addEventListener('click', (e) => { if (demoMenu.open && !demoMenu.contains(e.target as Node)) demoMenu.open = false; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') demoMenu.open = false; });
}

declare global {
  interface Window {
    portalBeacon?: { trackAction(): void };
  }
}
// First real use of the viewer: moving the map, pressing a control or searching. The shared beacon counts it once.
const countUse = (e: Event) => {
  if (!e.isTrusted) return;
  const on = e.type === 'click' ? 'button' : e.type === 'submit' ? 'form' : '.map2d, .map3d';
  if ((e.target as Element).closest(on)) window.portalBeacon?.trackAction();
};
for (const type of ['pointerdown', 'wheel', 'click', 'submit']) document.addEventListener(type, countUse, { capture: true, passive: true });

import { Map2D, type BasemapId, type DrawKind, type SelectedFeature } from './map2d';
import type { Layers3D, Map3D } from './map3d';
import { CATEGORIES, LAYERS, getDef, initialStack, moveLayer, setAllVisible, setOpacity, setVisible, type CategoryId } from './state/layerState';
import { decodeHash, deleteMap, encodeHash, loadSavedMaps, saveMap, type ViewMode, type ViewState } from './state/viewState';
import { CITY_NAME, SAMPLE_CENTER, YEAR_MAX, YEAR_MIN, locate, type BuildingProps } from './geo/sampleData';
import { parseCoordinateQuery, transformPoint, type SupportedCrs } from './geo/crs';
import { resolutionForScale, scaleDenominator, type MapView2D } from './geo/cameraMath';
import { formatScale, parseScale } from './geo/format';
import { $, debounce, esc, icon, toast } from './ui/dom';
import { RECORDS, ReplayPanel, isRecordKey } from './replay/panel';
import type { RecordKey, Version } from './replay/replay';
import { CITY_ORIGIN, CITY_RADIUS_M } from './city/city';
import { cityLonLat } from './city/geodesy';
import { HIDDEN_PROPERTIES, PROPERTY_LABELS, formatValue } from './ui/labels';

const MERCATOR_Z0 = 156543.03392804097;
const zoomToRes = (z: number) => MERCATOR_Z0 / 2 ** z;
const resToZoom = (r: number) => Math.log2(MERCATOR_Z0 / r);

type SheetView = 'layers' | 'stats' | 'maps' | 'info' | 'scene';
type Layer3DKey = 'imagery' | 'terrain' | 'buildings' | 'boundaries';

const DEFAULT_STATE: ViewState = { mode: '2d', lon: SAMPLE_CENTER[0], lat: SAMPLE_CENTER[1], zoom: 14.6, stack: initialStack(), year: YEAR_MAX };
let state: ViewState = decodeHash(location.hash, DEFAULT_STATE);
let basemap: BasemapId = 'sample';
let crs: SupportedCrs = 'EPSG:5186';
let selected: SelectedFeature | null = null;
let sheet: SheetView | null = null;
let sheetBeforeInfo: SheetView | null = null;
let activeTool = 'pan';
let category: CategoryId | 'all' = 'all';
let catalogQuery = '';
let basemapOpen = false;
let playTimer = 0;
let layers3d: Layers3D = {
  imagery: { on: true, opacity: 100 },
  terrain: { on: true, exaggeration: 1.5 },
  buildings: { on: true, opacity: 92 },
  boundaries: { on: true },
  year: state.year,
  basemap,
};
let map3d: Map3D | null = null;
const replay = new ReplayPanel();
/** Where the 3D view was before the big city was opened. Null while that is closed. */
let beforeCity: MapView2D | null = null;
let map3dLoading: Promise<Map3D> | null = null;

const map2d = new Map2D($('#map2d'), { lon: state.lon, lat: state.lat, resolution: zoomToRes(state.zoom), rotation: 0, zoom: state.zoom });
map2d.applyStack(state.stack);
map2d.setBasemap(basemap);

const USE_ORDER: BuildingProps['use'][] = ['주거', '상업', '업무', '공공'];
const USE_COLORS: Record<string, string> = { 주거: '#93c5fd', 상업: '#fbbf24', 업무: '#c4b5fd', 공공: '#6ee7b7' };
const GEOMETRY_LABEL = { point: '점', line: '선', polygon: '면' } as const;
const swatch = (id: string) => {
  const d = getDef(id);
  return `<span class="geo-ico geo-${d.geometry}" style="--c:${d.color}" aria-hidden="true"></span>`;
};

/* ------------------------------------------------------------ quick chips */

const CHIPS_2D: { id: string; label: string; emoji: string }[] = [
  { id: 'building', label: '건물', emoji: '🏢' },
  { id: 'bus-stop', label: '정류장', emoji: '🚌' },
  { id: 'cctv', label: 'CCTV', emoji: '📷' },
  { id: 'hydrant', label: '소화전', emoji: '🧯' },
  { id: 'park', label: '공원', emoji: '🌳' },
];
const CHIPS_3D: { id: Layer3DKey; label: string; emoji: string }[] = [
  { id: 'buildings', label: '3D 건물', emoji: '🏢' },
  { id: 'terrain', label: '지형', emoji: '⛰️' },
  { id: 'boundaries', label: '경계', emoji: '🗺️' },
  { id: 'imagery', label: '배경', emoji: '🖼️' },
];

function renderChips(): void {
  if (replay.key) {
    $('#chips').innerHTML = `${(Object.keys(RECORDS) as RecordKey[])
      .map((k) => `<button type="button" class="chip" data-replay="${k}" aria-pressed="${replay.key === k}"><span aria-hidden="true">${RECORDS[k].emoji}</span>${RECORDS[k].title}</button>`)
      .join('')}<button type="button" class="chip more" data-action="replay-close">재생 닫기 ✕</button>`;
    $('#chips').scrollLeft = 0;
    return;
  }
  if (beforeCity) {
    $('#chips').innerHTML = '<button type="button" class="chip city" data-action="home" aria-label="10만 동 도시, 처음 위치로"><span aria-hidden="true">🏙️</span>10만 동 도시</button><button type="button" class="chip more" data-action="city-close">도시 닫기 ✕</button>';
    $('#chips').scrollLeft = 0;
    return;
  }
  const chips =
    state.mode === '3d'
      ? CHIPS_3D.map((c) => `<button type="button" class="chip" data-chip3d="${c.id}" aria-pressed="${layers3d[c.id].on}"><span aria-hidden="true">${c.emoji}</span>${c.label}</button>`)
      : CHIPS_2D.map((c) => `<button type="button" class="chip" data-chip="${c.id}" aria-pressed="${isOn(c.id)}"><span aria-hidden="true">${c.emoji}</span>${c.label}</button>`);
  if (state.mode === '3d') chips.unshift('<button type="button" class="chip replay" data-replay="pool"><span aria-hidden="true">🛵</span>요청 재생</button>', '<button type="button" class="chip city" data-action="city-open"><span aria-hidden="true">🏙️</span>10만 동 도시</button>');
  chips.push(`<button type="button" class="chip more" data-open="${state.mode === '3d' ? 'scene' : 'layers'}">${state.mode === '3d' ? '3D 설정' : '레이어 더보기'} ›</button>`);
  $('#chips').innerHTML = chips.join('');
}

const isOn = (id: string) => Boolean(state.stack.find((s) => s.id === id)?.visible);

/* ----------------------------------------------------------------- menu */

function renderMenu(): void {
  const items: [string, string, string][] =
    beforeCity
      ? [['maps', '🔖', '저장한 화면']]
      : state.mode === '3d'
        ? [['scene', '🧱', '3D 장면 설정'], ['maps', '🔖', '저장한 화면']]
      : [['layers', '🗂️', '레이어 관리'], ['stats', '📊', '현재 화면 분석'], ['maps', '🔖', '저장한 화면']];
  $('#menu').innerHTML = `<div class="menu-head"><span class="brand-mark" aria-hidden="true"></span><div><strong>Spatial Map Viewer</strong><small>OpenLayers 2D · Cesium 3D 데모</small></div></div>
    <ul>
      ${items.map(([v, e, l]) => `<li><button type="button" data-open="${v}"><span aria-hidden="true">${e}</span>${l}</button></li>`).join('')}
      <li><button type="button" data-replay="pool"><span aria-hidden="true">🛵</span>요청 기록 재생</button></li>
      <li><button type="button" data-action="city-open"><span aria-hidden="true">🏙️</span>10만 동 도시</button></li>
      <li><button type="button" data-action="save-map"><span aria-hidden="true">💾</span>현재 화면 저장</button></li>
      <li><button type="button" data-action="copy-link"><span aria-hidden="true">🔗</span>현재 화면 링크 복사</button></li>
    </ul>
    <ul class="menu-links">
      <li><a href="https://duduri97.github.io/?from=portfolio">← duduri97 홈</a></li>
      <li><a href="https://github.com/duduri97/spatial-map-viewer">GitHub 저장소</a></li>
    </ul>
    <p class="menu-note">행정구역·도로·건물·시설·지형은 모두 코드로 만든 가상 데이터입니다.</p>`;
}

function setMenu(open: boolean): void {
  $('#menu').hidden = !open;
  document.querySelector('[data-action="menu"]')?.setAttribute('aria-expanded', String(open));
  if (open) {
    renderMenu();
    ($('#menu').querySelector('button') as HTMLElement | null)?.focus();
  }
}

/* ---------------------------------------------------------------- sheet */

const SHEET_TITLES: Record<SheetView, string> = {
  layers: '레이어',
  stats: '현재 화면 분석',
  maps: '저장한 화면',
  info: '',
  scene: '3D 장면',
};

function openSheet(view: SheetView | null): void {
  if (view === 'info' && sheet !== 'info') sheetBeforeInfo = sheet;
  sheet = view;
  renderSheet();
}

function renderSheet(): void {
  const el = $('#sheet');
  el.hidden = !sheet;
  document.body.classList.toggle('sheet-open', Boolean(sheet));
  if (!sheet) return;
  ($('[data-action="sheet-back"]', el) as HTMLElement).hidden = !(sheet === 'info' && sheetBeforeInfo);
  $('#sheet-title').textContent = sheet === 'info' ? selected?.layerName ?? '정보' : SHEET_TITLES[sheet];
  const body = $('#sheet-body');
  body.innerHTML =
    sheet === 'layers' ? layersView() : sheet === 'stats' ? statsView() : sheet === 'maps' ? mapsView() : sheet === 'info' ? infoView() : sceneView();
}

function layersView(): string {
  const visible = state.stack.filter((s) => s.visible);
  const stackHtml = visible
    .map((s, i) => {
      const d = getDef(s.id);
      return `<li class="stack-item">
        <div class="si-row">
          ${swatch(s.id)}
          <span class="si-name">${esc(d.name)}</span>
          <span class="si-btns">
            <button type="button" data-move="up" data-id="${s.id}" ${i === 0 ? 'disabled' : ''} aria-label="${esc(d.name)} 앞으로">↑</button>
            <button type="button" data-move="down" data-id="${s.id}" ${i === visible.length - 1 ? 'disabled' : ''} aria-label="${esc(d.name)} 뒤로">↓</button>
            <button type="button" data-off="${s.id}" aria-label="${esc(d.name)} 숨기기">숨김</button>
          </span>
        </div>
        <label class="si-opacity"><span class="sr">${esc(d.name)} 불투명도</span>
          <input type="range" min="0" max="100" step="5" value="${s.opacity}" data-opacity="${s.id}" aria-label="${esc(d.name)} 불투명도" />
          <output>${s.opacity}%</output>
        </label>
      </li>`;
    })
    .join('');
  const q = catalogQuery.trim();
  const catalog = LAYERS.filter((l) => !isOn(l.id) && (category === 'all' || l.category === category) && (!q || l.name.includes(q)))
    .map((d) => {
      const count = map2d.layerSource(d.id).getFeatures().length;
      const cat = CATEGORIES.find((c) => c.id === d.category)?.name ?? '';
      return `<li class="cat-item">${swatch(d.id)}<span class="ci-text"><strong>${esc(d.name)}</strong><small>${esc(cat)} · ${GEOMETRY_LABEL[d.geometry]} · ${count.toLocaleString('ko-KR')}건</small></span>
        <button type="button" class="add-btn" data-add="${d.id}" aria-label="${esc(d.name)} 지도에 추가">+ 추가</button></li>`;
    })
    .join('');
  return `<section class="blk">
      <div class="blk-head"><h3>지도에 표시 중 <span class="num">${visible.length}</span></h3>
        ${visible.length ? '<button type="button" class="link-btn" data-action="all-off">모두 숨기기</button>' : ''}</div>
      <p class="blk-note">목록 위쪽 레이어가 지도에서 앞에 그려집니다.</p>
      ${visible.length ? `<ol class="stack">${stackHtml}</ol>` : '<p class="empty">표시 중인 레이어가 없습니다. 아래에서 추가하세요.</p>'}
    </section>
    <section class="blk">
      <div class="blk-head"><h3>레이어 추가</h3>
        ${LAYERS.some((l) => !isOn(l.id)) ? '<button type="button" class="link-btn" data-action="all-on">모두 추가</button>' : ''}</div>
      <div class="seg-chips" role="group" aria-label="분류">
        ${[{ id: 'all', name: '전체' }, ...CATEGORIES]
          .map((c) => `<button type="button" data-category="${c.id}" aria-pressed="${category === c.id}">${esc(c.name)}</button>`)
          .join('')}
      </div>
      <label class="sr" for="catalog-q">레이어 이름 검색</label>
      <input id="catalog-q" class="field" type="search" data-catalog-q placeholder="레이어 이름으로 찾기" value="${esc(catalogQuery)}" />
      ${catalog ? `<ul class="catalog">${catalog}</ul>` : '<p class="empty small">추가할 레이어가 없습니다.</p>'}
    </section>`;
}

function infoView(): string {
  if (!selected) return '<p class="empty">지도에서 객체를 누르면 정보가 여기에 나옵니다.</p>';
  const p = selected.properties;
  const name = String(p.name ?? selected.id);
  const sub = [p.use, p.gu, p.dong].filter(Boolean).join(' · ');
  const rows = Object.entries(p)
    .filter(([k]) => !HIDDEN_PROPERTIES.has(k) && k !== 'name')
    .map(([k, v]) => `<div class="kv"><dt>${esc(PROPERTY_LABELS[k] ?? k)}</dt><dd>${esc(formatValue(k, v))}</dd></div>`)
    .join('');
  const hero =
    selected.layerId === 'building'
      ? `<div class="hero-bld" aria-hidden="true"><span style="height:${Math.min(100, Number(p.floors ?? 0) * 3.4)}%;background:${USE_COLORS[String(p.use)] ?? '#a5b4fc'}"></span></div>`
      : '';
  return `<div class="place">
      ${hero}
      <div>
        <p class="place-kind">${swatch(selected.layerId === 'building' ? 'building' : selected.layerId)}${esc(selected.layerName)}</p>
        <h3 class="place-name">${esc(name)}</h3>
        ${sub ? `<p class="place-sub">${esc(sub)}</p>` : ''}
      </div>
    </div>
    <div class="place-actions">
      <button type="button" class="pill-btn primary" data-action="zoom-selected">위치로 이동</button>
      <button type="button" class="pill-btn" data-action="copy-id">ID 복사</button>
      <button type="button" class="pill-btn" data-action="clear-selected">선택 해제</button>
    </div>
    <dl class="kvs">${rows}<div class="kv"><dt>객체 ID</dt><dd class="mono">${esc(selected.id)}</dd></div></dl>`;
}

function statsView(): string {
  const buildings = map2d.featuresInView('building').map((f) => ({ id: String(f.getId()), ...(f.getProperties() as BuildingProps) }));
  const total = buildings.length;
  const byUse = USE_ORDER.map((u) => ({ use: u, n: buildings.filter((b) => b.use === u).length }));
  const avg = total ? buildings.reduce((s, b) => s + b.floors, 0) / total : 0;
  const tall = [...buildings].sort((a, b) => b.floors - a.floors).slice(0, 3);
  const onLayers = state.stack.filter((s) => s.visible);
  const stacked = total
    ? `<div class="stackbar" role="img" aria-label="${byUse.map((u) => `${u.use} ${u.n}동`).join(', ')}">${byUse
        .filter((u) => u.n)
        .map((u) => `<span style="flex:${u.n};background:${USE_COLORS[u.use]}" title="${u.use} ${u.n}동"></span>`)
        .join('')}</div>
      <ul class="legend">${byUse.map((u) => `<li><i style="background:${USE_COLORS[u.use]}"></i>${u.use} <b>${u.n}</b><small>${total ? Math.round((u.n / total) * 100) : 0}%</small></li>`).join('')}</ul>`
    : '<p class="empty small">화면 안에 건물이 없거나 건물 레이어가 숨겨져 있습니다.</p>';
  return `<p class="blk-note">지도를 움직이면 화면 안의 객체를 다시 셉니다.</p>
    <div class="metrics">
      <div><span>건물</span><strong>${total.toLocaleString('ko-KR')}</strong><small>동</small></div>
      <div><span>평균 층수</span><strong>${avg.toFixed(1)}</strong><small>층</small></div>
      <div><span>표시 레이어</span><strong>${onLayers.length}</strong><small>개</small></div>
    </div>
    <section class="blk"><h3>건물 용도 구성</h3>${stacked}</section>
    ${
      tall.length
        ? `<section class="blk"><h3>높은 건물 순</h3><ol class="rank">${tall
            .map((b, i) => `<li><button type="button" data-select-id="${esc(b.id)}"><span class="rk">${i + 1}</span><span class="rk-name">${esc(b.name)}</span><span class="rk-val">${b.floors}층</span></button></li>`)
            .join('')}</ol></section>`
        : ''
    }
    <section class="blk"><h3>레이어별 객체 수</h3><ul class="counts">${
      onLayers.map((s) => `<li>${swatch(s.id)}<span>${esc(getDef(s.id).name)}</span><b>${map2d.featuresInView(s.id).length.toLocaleString('ko-KR')}</b></li>`).join('') ||
      '<li class="empty small">표시 중인 레이어가 없습니다.</li>'
    }</ul></section>`;
}

function mapsView(): string {
  const maps = loadSavedMaps(localStorage);
  return `<button type="button" class="pill-btn primary wide" data-action="save-map">＋ 현재 화면 저장</button>
    <p class="blk-note">이 브라우저(localStorage)에만 저장됩니다. 서버로 보내지 않습니다.</p>
    ${
      maps.length
        ? `<ul class="saved">${maps
            .map((m) => {
              const mode = new URLSearchParams(m.hash.slice(1)).get('m') === '3d' ? '3D' : '2D';
              return `<li><button type="button" class="sv-open" data-open-map="${esc(m.id)}"><span class="sv-badge">${mode}</span><span class="sv-text"><strong>${esc(m.name)}</strong><small>${esc(new Date(m.savedAt).toLocaleString('ko-KR'))}</small></span></button>
                <button type="button" class="sv-del" data-del-map="${esc(m.id)}" aria-label="${esc(m.name)} 삭제">삭제</button></li>`;
            })
            .join('')}</ul>`
        : '<p class="empty">아직 저장한 화면이 없습니다.</p>'
    }`;
}

function sceneView(): string {
  const stats = map3d?.stats();
  const max = Math.max(1, ...(stats?.byYear.map((b) => b.count) ?? [1]));
  const row = (key: Layer3DKey, title: string, desc: string, slider = '') => `<li class="scene-row ${layers3d[key].on ? '' : 'is-off'}">
      <div class="sr-head">
        <span class="sr-text"><strong>${esc(title)}</strong><small>${esc(desc)}</small></span>
        <label class="switch"><input type="checkbox" role="switch" data-3d-toggle="${key}" ${layers3d[key].on ? 'checked' : ''} aria-label="${esc(title)} 표시" /><span aria-hidden="true"></span></label>
      </div>${slider}</li>`;
  const range = (key: string, label: string, value: number, min: number, max: number, step: number, text: string) =>
    `<label class="sr-range"><span>${esc(label)}</span><input type="range" data-3d-range="${key}" min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${esc(label)}" /><output>${text}</output></label>`;
  return `<ul class="scene">
      ${row('buildings', '3D 건물', `샘플 외곽 × 층수 3.3m · ${stats?.total ?? '-'}동`, range('buildings', '불투명도', layers3d.buildings.opacity, 10, 100, 5, `${layers3d.buildings.opacity}%`))}
      ${row('terrain', '지형', '코드로 만든 가상 산지(DEM 아님)', range('terrain', '높이 배율', layers3d.terrain.exaggeration, 1, 3, 0.5, `${layers3d.terrain.exaggeration.toFixed(1)}×`))}
      ${row('imagery', '바탕 지도', basemap === 'osm' ? 'OpenStreetMap 타일 (실제 위치 참고용)' : '생성한 섬·도로·공원·등고선을 지형에 입힘', range('imagery', '불투명도', layers3d.imagery.opacity, 0, 100, 5, `${layers3d.imagery.opacity}%`))}
      ${row('boundaries', '행정경계', '가상 9개 구 경계선과 이름')}
    </ul>
    <ul class="legend inline">${USE_ORDER.map((u) => `<li><i style="background:${USE_COLORS[u]}"></i>${u}</li>`).join('')}<li><i style="background:#f472b6"></i>${layers3d.year}년 준공</li></ul>
    ${
      stats
        ? `<section class="blk"><h3>연도별 준공 건물</h3><div class="cols" role="img" aria-label="${stats.byYear.map((b) => `${b.year}년 ${b.count}동`).join(', ')}">${[...stats.byYear]
            .reverse()
            .map(
              (b) =>
                `<button type="button" class="col ${b.year === layers3d.year ? 'is-current' : ''}" data-year="${b.year}" aria-label="${b.year}년 ${b.count}동, 이 연도로 보기"><span class="col-bar" style="height:${((b.count / max) * 100).toFixed(0)}%"></span><span class="col-val">${b.count}</span><span class="col-year">${String(b.year).slice(2)}</span></button>`,
            )
            .join('')}</div></section>`
        : ''
    }`;
}

/* ----------------------------------------------------------- bottom dock */

const TOOLS_2D: { id: string; label: string; icon: string }[] = [
  { id: 'pan', label: '이동·선택', icon: 'hand' },
  { id: 'measure-length', label: '거리 재기', icon: 'ruler' },
  { id: 'measure-area', label: '면적 재기', icon: 'area' },
  { id: 'draw-Point', label: '점 메모', icon: 'pin' },
  { id: 'draw-LineString', label: '선 메모', icon: 'pen' },
  { id: 'draw-Polygon', label: '면 메모', icon: 'shape' },
];

function timelineText({ total, newThisYear }: { total: number; newThisYear: number }): string {
  if (map3d?.city && !map3d.city.ready) return '건물을 불러오는 중…';
  return `${total.toLocaleString('ko-KR')}동<span class="tl-new"> · 그해 신축 ${newThisYear.toLocaleString('ko-KR')}동</span>`;
}

function renderDock(): void {
  const dock = $('#dock');
  if (replay.key) {
    dock.className = 'dock replay';
    dock.setAttribute('role', 'group');
    dock.setAttribute('aria-label', '요청 기록 재생');
    dock.innerHTML = replay.html();
    return;
  }
  if (state.mode === '3d') {
    const ticks = [];
    for (let y = YEAR_MIN; y <= YEAR_MAX; y++) ticks.push(`<span class="${y === layers3d.year ? 'is-current' : ''}">${y}</span>`);
    const stats = map3d?.stats();
    dock.className = 'dock timeline';
    dock.setAttribute('role', 'group');
    dock.setAttribute('aria-label', '준공 연도 타임라인');
    dock.innerHTML = `<button type="button" class="play" data-action="play" aria-label="${playTimer ? '재생 멈춤' : '연도 순서대로 재생'}">${playTimer ? '❚❚' : '▶'}</button>
      <div class="tl-track">
        <div class="tl-top"><strong>${layers3d.year}년까지 준공</strong><span>${stats ? timelineText(stats) : ''}</span></div>
        <input type="range" class="tl-range" min="${YEAR_MIN}" max="${YEAR_MAX}" step="1" value="${layers3d.year}" aria-label="기준 연도" />
        <div class="tl-ticks" aria-hidden="true">${ticks.join('')}</div>
      </div>
      <span class="dock-sep" aria-hidden="true"></span>
      <button type="button" class="tool" data-tool="measure-3d" aria-pressed="${activeTool === 'measure-3d'}" aria-label="3D 거리 재기" data-tip="3D 거리 재기">${icon('ruler')}</button>
      <button type="button" class="tool" data-action="clear" aria-label="측정 지우기" data-tip="지우기">${icon('clear')}</button>`;
    return;
  }
  dock.className = 'dock';
  dock.setAttribute('role', 'toolbar');
  dock.setAttribute('aria-label', '지도 도구');
  const tools = TOOLS_2D.map(
    (t, i) =>
      `${i === 1 || i === 3 ? '<span class="dock-sep" aria-hidden="true"></span>' : ''}<button type="button" class="tool" data-tool="${t.id}" aria-pressed="${activeTool === t.id}" aria-label="${t.label}" data-tip="${t.label}">${icon(t.icon)}</button>`,
  ).join('');
  dock.innerHTML = `${tools}<span class="dock-sep" aria-hidden="true"></span>
    <button type="button" class="tool" data-action="clear" aria-label="측정·메모 지우기" data-tip="지우기">${icon('clear')}</button>
    <button type="button" class="tool" data-action="export" aria-label="지도 이미지 저장" data-tip="PNG 저장">${icon('export')}</button>`;
}

const dockFocus = (selector: string) => (document.querySelector(selector) as HTMLElement | null)?.focus();

function setReadout(text: string | null): void {
  const el = $('#readout');
  el.hidden = !text;
  el.textContent = text ?? '';
}

function selectTool(id: string): void {
  map2d.stopInteraction();
  map3d?.stopMeasure();
  activeTool = id;
  setReadout(null);
  if (id === 'measure-length' || id === 'measure-area') {
    const label = id === 'measure-length' ? '거리' : '면적';
    map2d.startMeasure(id === 'measure-length' ? 'length' : 'area', (text) => setReadout(`${label} ${text} · 계속 측정하거나 Esc로 끝내기`));
    setReadout(`${label} 재기 · 클릭으로 점 추가, 더블클릭으로 끝 · Backspace 한 점 취소`);
  } else if (id.startsWith('draw-')) {
    map2d.startDraw(id.slice(5) as DrawKind);
    setReadout('메모 그리기 · 클릭으로 그리고 더블클릭으로 끝 · Esc 종료');
  } else if (id === 'measure-3d') {
    map3d?.startMeasure((text, done) => {
      if (done) {
        activeTool = 'pan';
        renderDock();
        setReadout(text ? `3D 거리 ${text}` : null);
      } else setReadout(`3D 거리 ${text} · 더블클릭이나 오른쪽 클릭으로 끝`);
    });
    setReadout('3D 거리 재기 · 지형이나 건물을 클릭해 점 추가');
  }
  renderDock();
}

/* -------------------------------------------------------------- basemaps */

const BASEMAPS: { id: BasemapId; label: string }[] = [
  { id: 'sample', label: '샘플 바탕' },
  { id: 'sample-dark', label: '야간' },
  { id: 'osm', label: 'OSM 위치' },
  { id: 'none', label: '없음' },
];

function renderAttribution(): void {
  $('#fl-attr').innerHTML =
    basemap === 'osm'
      ? '샘플 데이터 · 배경 © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      : '샘플 데이터 · 섬·도로·건물은 모두 생성한 가상 데이터';
}

function renderBasemaps(): void {
  renderAttribution();
  const next = BASEMAPS[(BASEMAPS.findIndex((b) => b.id === basemap) + 1) % BASEMAPS.length];
  $('#basemaps').innerHTML = `<button type="button" class="bm-main bm-${next.id}" data-action="toggle-basemaps" aria-expanded="${basemapOpen}" aria-controls="bm-list">
      <span class="bm-thumb" aria-hidden="true"></span><span class="bm-cap">배경</span></button>
    <div class="bm-list" id="bm-list" ${basemapOpen ? '' : 'hidden'} role="radiogroup" aria-label="배경지도">
      ${BASEMAPS.map((b) => `<button type="button" role="radio" class="bm-opt bm-${b.id}" data-basemap="${b.id}" aria-checked="${basemap === b.id}"><span class="bm-thumb" aria-hidden="true"></span>${b.label}</button>`).join('')}
    </div>`;
}

/* ------------------------------------------------------------- 2D ↔ 3D */

function currentView() {
  return state.mode === '3d' && map3d ? map3d.getView() : map2d.getView();
}

async function ensure3d(): Promise<Map3D> {
  if (map3d) return map3d;
  if (!map3dLoading) {
    (window as unknown as { CESIUM_BASE_URL: string }).CESIUM_BASE_URL = new URL('./cesium/', document.baseURI).href;
    map3dLoading = import('./map3d').then(({ Map3D }) => {
      const m = new Map3D($('#map3d'), map2d.data, { ...layers3d, basemap });
      m.onSelect((s) => onSelected(s));
      m.onMoveEnd(() => {
        if (state.mode !== '3d') return;
        const v = m.getView();
        updatePlace(v.lon, v.lat, v.resolution);
        syncHash();
      });
      map3d = m;
      return m;
    });
  }
  return map3dLoading;
}

async function switchMode(mode: ViewMode): Promise<void> {
  if (mode === state.mode) return;
  selectTool('pan');
  stopPlay();
  onSelected(null);
  closeReplay();
  closeCity();
  if (mode === '3d') {
    const view = map2d.getView();
    const loading = $('#loading');
    loading.hidden = false;
    $('#map3d').hidden = false;
    try {
      const m = await ensure3d();
      m.update({ basemap });
      m.resize();
      m.setFromView(view);
    } catch (err) {
      console.error(err);
      $('#map3d').hidden = true;
      loading.hidden = true;
      toast('3D 장면을 열지 못했습니다. WebGL을 지원하는 브라우저인지 확인해 주세요.', 4000);
      return;
    }
    loading.hidden = true;
    $('#map2d').hidden = true;
    state = { ...state, mode: '3d' };
    if (sheet && sheet !== 'maps') sheet = 'scene';
  } else {
    const view = map3d?.getView();
    $('#map2d').hidden = false;
    $('#map3d').hidden = true;
    map2d.updateSize();
    if (view) map2d.setView(view);
    state = { ...state, mode: '2d' };
    if (sheet === 'scene') sheet = 'layers';
  }
  document.body.dataset.mode = state.mode;
  document.querySelectorAll<HTMLElement>('[data-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === state.mode)));
  renderAll();
  syncHash();
}

/* --------------------------------------------------------------- replay */

async function openReplay(key: RecordKey): Promise<void> {
  setMenu(false);
  if (state.mode !== '3d') await switchMode('3d');
  closeCity();
  if (!map3d) return;
  selectTool('pan');
  stopPlay();
  openSheet(null);
  if (!(await replay.open(map3d, key))) return;
  // At night and with see-through buildings the requests are easy to follow. Closing puts the scene back.
  map3d.update({ basemap: 'sample-dark', buildings: { on: true, opacity: 40 }, boundaries: { on: false } });
  document.body.classList.add('is-replay');
  renderChips();
  renderDock();
  syncHash();
}

function closeReplay(): void {
  if (!replay.key) return;
  replay.close();
  map3d?.update({ basemap, buildings: layers3d.buildings, boundaries: layers3d.boundaries });
  document.body.classList.remove('is-replay');
  renderChips();
  $('#chips').scrollLeft = 0;
  renderDock();
  syncHash();
}

/* ------------------------------------------------ city of 100,000 */

const inCity = (lon: number, lat: number) => {
  const [e, n] = cityLonLat(CITY_RADIUS_M, CITY_RADIUS_M);
  return Math.abs(lon - CITY_ORIGIN.lon) < e - CITY_ORIGIN.lon && Math.abs(lat - CITY_ORIGIN.lat) < n - CITY_ORIGIN.lat;
};

async function openCity(view: MapView2D | null = null): Promise<void> {
  setMenu(false);
  if (state.mode !== '3d') await switchMode('3d');
  closeReplay();
  if (!map3d || beforeCity) return;
  selectTool('pan');
  stopPlay();
  onSelected(null);
  openSheet(null);
  const now = map3d.getView();
  // A link can open the city right away. Then there is no view to go back to.
  beforeCity = inCity(now.lon, now.lat) ? { lon: DEFAULT_STATE.lon, lat: DEFAULT_STATE.lat, resolution: zoomToRes(DEFAULT_STATE.zoom), rotation: 0 } : now;
  map3d.update({ basemap: 'sample' });
  document.body.classList.add('is-city');
  const opened = map3d.openCity(new URL('./city/tileset.json', document.baseURI).href, view && inCity(view.lon, view.lat) ? view : null, () => {
    renderDock();
    if (map3d?.city?.failed) toast('건물 일부를 불러오지 못했습니다. 도시를 닫았다가 다시 열어 주세요.', 4000);
  });
  renderChips();
  renderDock();
  syncHash();
  try {
    if (await opened) renderDock();
  } catch (err) {
    console.error(err);
    closeCity();
    toast('도시를 불러오지 못했습니다. 잠시 뒤 다시 눌러 주세요.', 4000);
  }
}

function closeCity(): void {
  if (!beforeCity) return;
  const back = beforeCity;
  beforeCity = null;
  stopPlay();
  onSelected(null);
  map3d?.closeCity();
  map3d?.update({ basemap });
  map3d?.setFromView(back);
  document.body.classList.remove('is-city');
  renderChips();
  renderDock();
  syncHash();
}

/* ---------------------------------------------------------- 3D timeline */

function setYear(year: number): void {
  layers3d = { ...layers3d, year };
  state = { ...state, year };
  map3d?.update({ year });
  // The chosen building may not stand yet in this year.
  if (beforeCity && Number(selected?.properties.builtYear) > year) onSelected(null);
  renderDock();
  if (sheet === 'scene') renderSheet();
  syncHash();
}

function stopPlay(): void {
  if (!playTimer) return;
  window.clearInterval(playTimer);
  playTimer = 0;
  if (state.mode === '3d') renderDock();
}

function togglePlay(): void {
  if (playTimer) return stopPlay();
  if (layers3d.year >= YEAR_MAX) setYear(YEAR_MIN);
  playTimer = window.setInterval(() => {
    if (layers3d.year >= YEAR_MAX) return stopPlay();
    setYear(layers3d.year + 1);
  }, 1100);
  renderDock();
}

/* ------------------------------------------------------------ selection */

function onSelected(s: SelectedFeature | null): void {
  selected = s;
  if (!s) map3d?.city?.deselect();
  if (s) openSheet('info');
  else if (sheet === 'info') {
    sheet = sheetBeforeInfo;
    sheetBeforeInfo = null;
    renderSheet();
  }
}
map2d.onSelect((s) => onSelected(s));

/* --------------------------------------------------------------- search */

interface SearchHit {
  label: string;
  kind: string;
  run: () => void;
}

function searchHits(query: string): SearchHit[] {
  const q = query.trim();
  if (!q) return [];
  const hits: SearchHit[] = [];
  const coord = parseCoordinateQuery(q);
  if (coord) hits.push({ label: `${coord.lon.toFixed(6)}, ${coord.lat.toFixed(6)}`, kind: `좌표 ${coord.crs}`, run: () => goTo(coord.lon, coord.lat) });
  const lower = q.toLowerCase();
  for (const p of map2d.data.places) {
    if (p.name.toLowerCase().includes(lower)) hits.push({ label: p.name, kind: p.kind, run: () => goTo(p.lon, p.lat, p.kind === '행정구역' ? 16 : 17.5) });
  }
  const digits = q.replace(/\D/g, '');
  for (const key of ['building', 'cctv', 'hydrant', 'busStop', 'park'] as const) {
    for (const f of map2d.data[key].features) {
      const name = String(f.properties.name ?? '');
      if (name.toLowerCase().includes(lower) || f.id.toLowerCase().includes(lower) || (digits.length >= 3 && f.id.endsWith(digits))) {
        hits.push({ label: name, kind: f.id, run: () => goToFeature(f.id) });
      }
      if (hits.length > 40) break;
    }
  }
  return hits.slice(0, 8);
}

function goTo(lon: number, lat: number, zoom = 17): void {
  if (!inCity(lon, lat)) closeCity();
  if (state.mode === '3d' && map3d) map3d.flyTo(lon, lat, 900);
  else map2d.flyTo(lon, lat, zoom);
}

function goToFeature(id: string): void {
  if (map3d?.city && selected?.id === id) return map3d.flyTo(Number(selected.lon), Number(selected.lat), 520);
  closeCity();
  if (state.mode === '3d' && map3d) {
    if (!map3d.selectById(id)) {
      const ext = map2d.findFeature(id)?.getGeometry()?.getExtent();
      if (ext) {
        const [lon, lat] = transformPoint((ext[0] + ext[2]) / 2, (ext[1] + ext[3]) / 2, 'EPSG:3857', 'EPSG:4326');
        map3d.flyTo(lon, lat, 700);
      }
      toast('3D에서는 건물만 선택됩니다. 해당 위치로 이동했습니다.');
    }
    return;
  }
  const f = map2d.findFeature(id);
  if (!f) return;
  const layerId = String(f.get('__layer'));
  if (!isOn(layerId)) {
    commitStack(setVisible(state.stack, layerId, true));
    toast(`${getDef(layerId).name} 레이어를 켰습니다.`);
  }
  map2d.zoomToFeature(f);
}

let hits: SearchHit[] = [];
let hitIndex = -1;

function renderHits(): void {
  const list = $('#search-results');
  const input = $('#search-input') as HTMLInputElement;
  const q = input.value.trim();
  if (!hits.length) {
    const show = q.length > 0 && document.activeElement === input;
    list.innerHTML = show ? '<li class="no-hit" aria-disabled="true">결과 없음 · 예) 가람구, 0012, 125.62 36.21, 75900 403000</li>' : '';
    list.hidden = !show;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    return;
  }
  list.innerHTML = hits
    .map((h, i) => `<li role="option" id="hit-${i}" data-hit="${i}" aria-selected="${i === hitIndex}"><span class="hit-ico" aria-hidden="true">${h.kind.startsWith('좌표') ? '⌖' : h.kind === '행정구역' ? '◎' : '●'}</span><strong>${esc(h.label)}</strong><small>${esc(h.kind)}</small></li>`)
    .join('');
  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  if (hitIndex >= 0) input.setAttribute('aria-activedescendant', `hit-${hitIndex}`);
}

function runHit(i: number): void {
  const hit = hits[i];
  if (!hit) return;
  hit.run();
  const input = $('#search-input') as HTMLInputElement;
  input.value = hit.label;
  input.blur();
  hits = [];
  hitIndex = -1;
  renderHits();
}

/* ------------------------------------------------------------ footline */

function updatePlace(lon: number, lat: number, resolution: number): void {
  const loc = locate(lon, lat);
  $('#foot-place').textContent = beforeCity ? '10만 동 가상 도시' : loc ? `${CITY_NAME} ${loc.gu} ${loc.dong}` : `${CITY_NAME} 영역 밖`;
  const scale = $('#scale-input') as HTMLInputElement;
  if (document.activeElement !== scale) scale.value = formatScale(scaleDenominator(resolution, lat));
  if (state.mode === '3d') showCoord(lon, lat);
}

function showCoord(lon: number, lat: number): void {
  const [x, y] = transformPoint(lon, lat, 'EPSG:4326', crs);
  const d = crs === 'EPSG:4326' ? 6 : 1;
  $('#coord').textContent = `${x.toFixed(d)}, ${y.toFixed(d)}`;
}

const CRS_CYCLE: SupportedCrs[] = ['EPSG:5186', 'EPSG:4326', 'EPSG:3857'];

/* --------------------------------------------------------- hash & maps */

const syncHash = debounce(() => {
  const v = currentView();
  state = { ...state, lon: v.lon, lat: v.lat, zoom: resToZoom(v.resolution), year: layers3d.year, replay: replay.key ?? undefined, city: beforeCity ? true : undefined };
  history.replaceState(null, '', encodeHash(state));
}, 300);

function applyState(next: ViewState): void {
  selectTool('pan');
  closeReplay();
  closeCity();
  const targetMode = next.mode;
  state = { ...next, mode: state.mode };
  layers3d = { ...layers3d, year: next.year };
  map2d.applyStack(next.stack);
  const view = { lon: next.lon, lat: next.lat, resolution: zoomToRes(next.zoom), rotation: 0 };
  map2d.setView(view);
  map3d?.update({ year: next.year });
  if (targetMode !== state.mode) {
    void switchMode(targetMode).then(() => {
      map3d?.setFromView(view);
      if (next.replay) void openReplay(next.replay);
      else if (next.city) void openCity(view);
    });
  } else if (state.mode === '3d') {
    map3d?.setFromView(view);
    if (next.replay) void openReplay(next.replay);
    else if (next.city) void openCity(view);
  }
  renderAll();
}

function commitStack(next: ViewState['stack']): void {
  state = { ...state, stack: next };
  map2d.applyStack(next);
  renderChips();
  if (sheet === 'layers' || sheet === 'stats') renderSheet();
  syncHash();
}

function renderAll(): void {
  renderChips();
  renderSheet();
  renderDock();
  renderBasemaps();
  const v = currentView();
  updatePlace(v.lon, v.lat, v.resolution);
}

function goHome(): void {
  if (map3d?.city) return map3d.city.overview(0.9);
  const view = { lon: DEFAULT_STATE.lon, lat: DEFAULT_STATE.lat, resolution: zoomToRes(DEFAULT_STATE.zoom), rotation: 0 };
  if (state.mode === '3d') map3d?.setFromView(view);
  else map2d.setView(view, true);
}

/* --------------------------------------------------------------- events */

document.addEventListener('click', async (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest('#menu') && !t.closest('[data-action="menu"]')) setMenu(false);
  if (!t.closest('#search')) {
    hits = [];
    renderHits();
  }
  if (!t.closest('#basemaps') && basemapOpen) {
    basemapOpen = false;
    renderBasemaps();
  }
  const btn = t.closest<HTMLElement>('button, [data-hit]');
  if (!btn) return;
  const d = btn.dataset;

  if (d.mode) return void (await switchMode(d.mode as ViewMode));
  if (isRecordKey(d.replay)) return void (await openReplay(d.replay));
  if (d.replayVersion) {
    replay.setVersion(d.replayVersion as Version);
    renderDock();
    dockFocus(`[data-replay-version="${d.replayVersion}"]`);
    return;
  }
  if (d.open) {
    setMenu(false);
    return openSheet(sheet === d.open ? null : (d.open as SheetView));
  }
  if (d.chip) return commitStack(setVisible(state.stack, d.chip, !isOn(d.chip)));
  if (d.chip3d) {
    const key = d.chip3d as Layer3DKey;
    layers3d = { ...layers3d, [key]: { ...layers3d[key], on: !layers3d[key].on } };
    map3d?.update({ [key]: layers3d[key] });
    renderChips();
    if (sheet === 'scene') renderSheet();
    return;
  }
  if (d.add) return commitStack(setVisible(state.stack, d.add, true));
  if (d.off) return commitStack(setVisible(state.stack, d.off, false));
  if (d.move) return commitStack(moveLayer(state.stack, d.id ?? '', d.move as 'up' | 'down'));
  if (d.category) {
    category = d.category as CategoryId | 'all';
    return renderSheet();
  }
  if (d.tool) return selectTool(activeTool === d.tool && d.tool !== 'pan' ? 'pan' : d.tool);
  if (d.zoom) {
    const z = Number(d.zoom) as 1 | -1;
    return state.mode === '3d' ? map3d?.zoomBy(z) : map2d.zoomBy(z);
  }
  if (d.basemap) {
    basemap = d.basemap as BasemapId;
    map2d.setBasemap(basemap);
    layers3d = { ...layers3d, basemap };
    map3d?.update({ basemap });
    basemapOpen = false;
    renderBasemaps();
    if (basemap === 'osm') toast('OSM은 실제 위치 확인용입니다. 샘플 도시는 바다 위 가상 좌표에 있습니다.', 3600);
    return;
  }
  if (d.hit) return runHit(Number(d.hit));
  if (d.year) return setYear(Number(d.year));
  if (d.selectId) {
    const f = map2d.findFeature(d.selectId);
    if (f) map2d.zoomToFeature(f);
    return;
  }
  if (d.openMap) {
    const m = loadSavedMaps(localStorage).find((x) => x.id === d.openMap);
    if (m) {
      applyState(decodeHash(m.hash, DEFAULT_STATE));
      toast(`"${m.name}" 화면을 열었습니다.`);
    }
    return;
  }
  if (d.delMap) {
    deleteMap(localStorage, d.delMap);
    return renderSheet();
  }

  switch (d.action) {
    case 'menu':
      return setMenu(Boolean($("#menu").hidden));
    case 'close-sheet':
      if (sheet === 'info') map2d.select(null);
      map3d?.city?.deselect();
      sheetBeforeInfo = null;
      selected = null;
      return openSheet(null);
    case 'sheet-back':
      if (state.mode === '2d') map2d.select(null);
      else onSelected(null);
      return;
    case 'toggle-basemaps':
      basemapOpen = !basemapOpen;
      return renderBasemaps();
    case 'all-on':
      return commitStack(setAllVisible(state.stack, true));
    case 'all-off':
      return commitStack(setAllVisible(state.stack, false));
    case 'north':
      return state.mode === '3d' ? map3d?.resetNorth() : map2d.resetNorth();
    case 'home':
      return goHome();
    case 'replay-play':
      return replay.toggle();
    case 'replay-look':
      return replay.showTelling();
    case 'replay-uncall':
      return replay.pick(-1);
    case 'replay-close':
      return closeReplay();
    case 'city-open':
      return void (await openCity());
    case 'city-close':
      return closeCity();
    case 'play':
      return togglePlay();
    case 'clear':
      selectTool('pan');
      map2d.clearDrawings();
      map3d?.clearMeasure();
      return toast('측정·메모를 지웠습니다.');
    case 'export': {
      const blob = await map2d.exportPng();
      if (!blob) return toast('이미지를 만들지 못했습니다.');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `map-${new Date().toISOString().slice(0, 10)}.png`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      return toast('지도를 PNG로 저장했습니다. (배경 색 필터는 빠집니다)');
    }
    case 'clear-selected':
      if (state.mode === '2d') map2d.select(null);
      else onSelected(null);
      return;
    case 'zoom-selected':
      if (selected) goToFeature(selected.id);
      return;
    case 'copy-id':
      if (selected) {
        try {
          await navigator.clipboard.writeText(selected.id);
          toast(`${selected.id} 복사함`);
        } catch {
          toast('복사하지 못했습니다.');
        }
      }
      return;
    case 'save-map': {
      setMenu(false);
      ($('#save-name') as HTMLInputElement).value = '';
      ($('#save-dialog') as HTMLDialogElement).showModal();
      return;
    }
    case 'copy-link':
      setMenu(false);
      syncHash();
      window.setTimeout(async () => {
        try {
          await navigator.clipboard.writeText(location.href);
          toast('현재 화면 링크를 복사했습니다.');
        } catch {
          toast('복사하지 못했습니다. 주소창 링크를 사용해 주세요.');
        }
      }, 320);
      return;
  }
});

$('#fl-crs').addEventListener('click', () => {
  crs = CRS_CYCLE[(CRS_CYCLE.indexOf(crs) + 1) % CRS_CYCLE.length];
  $('#fl-crs').textContent = crs;
  const v = currentView();
  showCoord(v.lon, v.lat);
});

document.addEventListener('change', (e) => {
  const t = e.target as HTMLInputElement;
  if (t.dataset['3dToggle']) {
    const key = t.dataset['3dToggle'] as Layer3DKey;
    layers3d = { ...layers3d, [key]: { ...layers3d[key], on: t.checked } };
    map3d?.update({ [key]: layers3d[key] });
    renderSheet();
    renderChips();
  }
});

document.addEventListener('input', (e) => {
  const t = e.target as HTMLInputElement;
  if (t.dataset.opacity) {
    const out = t.nextElementSibling;
    if (out) out.textContent = `${t.value}%`;
    state = { ...state, stack: setOpacity(state.stack, t.dataset.opacity, Number(t.value)) };
    map2d.applyStack(state.stack);
    syncHash();
  } else if (t.hasAttribute('data-catalog-q')) {
    catalogQuery = t.value;
    renderSheet();
    const input = document.getElementById('catalog-q') as HTMLInputElement | null;
    input?.focus();
    input?.setSelectionRange(catalogQuery.length, catalogQuery.length);
  } else if (t.dataset['3dRange']) {
    const key = t.dataset['3dRange'] as 'imagery' | 'terrain' | 'buildings';
    const value = Number(t.value);
    const out = t.nextElementSibling;
    if (key === 'terrain') {
      if (out) out.textContent = `${value.toFixed(1)}×`;
      layers3d = { ...layers3d, terrain: { ...layers3d.terrain, exaggeration: value } };
    } else {
      if (out) out.textContent = `${value}%`;
      layers3d = { ...layers3d, [key]: { ...layers3d[key], opacity: value } };
    }
    map3d?.update({ [key]: layers3d[key] });
  } else if (t.classList.contains('rp-range')) {
    replay.seek(Number(t.value));
  } else if (t.classList.contains('tl-range')) {
    stopPlay();
    setYear(Number(t.value));
    (document.querySelector('.tl-range') as HTMLInputElement | null)?.focus();
  }
});

const searchInput = $('#search-input') as HTMLInputElement;
searchInput.addEventListener('input', () => {
  hits = searchHits(searchInput.value);
  hitIndex = hits.length ? 0 : -1;
  renderHits();
});
searchInput.addEventListener('keydown', (e) => {
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && hits.length) {
    e.preventDefault();
    hitIndex = (hitIndex + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length;
    renderHits();
  } else if (e.key === 'Escape') {
    hits = [];
    searchInput.value = '';
    renderHits();
  }
});
$('#search').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!hits.length) hits = searchHits(searchInput.value);
  if (hits.length) runHit(Math.max(0, hitIndex));
  else toast('검색 결과가 없습니다.');
});

$('#scale-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#scale-input') as HTMLInputElement;
  const scale = parseScale(input.value);
  const v = currentView();
  if (!scale) {
    toast('축척은 1:500 ~ 1:5,000,000 사이로 입력해 주세요.');
    input.value = formatScale(scaleDenominator(v.resolution, v.lat));
    return;
  }
  const next = { ...v, resolution: resolutionForScale(scale, v.lat) };
  if (state.mode === '3d') map3d?.setFromView(next);
  else map2d.setView(next, true);
  input.blur();
});

($('#save-dialog') as HTMLDialogElement).addEventListener('close', () => {
  const dlg = $('#save-dialog') as HTMLDialogElement;
  if (dlg.returnValue !== 'save') return;
  const v = currentView();
  state = { ...state, lon: v.lon, lat: v.lat, zoom: resToZoom(v.resolution), year: layers3d.year };
  const list = saveMap(localStorage, ($('#save-name') as HTMLInputElement).value, encodeHash(state));
  toast(`"${list[0].name}" 화면을 저장했습니다.`);
  if (sheet === 'maps') renderSheet();
});

document.addEventListener('keydown', (e) => {
  const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
  if (e.key === '/' && !typing) {
    e.preventDefault();
    searchInput.focus();
  } else if (e.key === 'Escape') {
    if (activeTool !== 'pan') selectTool('pan');
    replay.pick(-1);
    setMenu(false);
    if (basemapOpen) {
      basemapOpen = false;
      renderBasemaps();
    }
  } else if (e.key === 'Backspace' && !typing && state.mode === '2d' && activeTool !== 'pan') {
    e.preventDefault();
    map2d.undoLastPoint();
  }
});

map2d.map.on('pointermove', (evt) => {
  if (state.mode !== '2d') return;
  const [lon, lat] = transformPoint(evt.coordinate[0], evt.coordinate[1], 'EPSG:3857', 'EPSG:4326');
  showCoord(lon, lat);
});
map2d.map.on('moveend', () => {
  if (state.mode !== '2d') return;
  const v = map2d.getView();
  updatePlace(v.lon, v.lat, v.resolution);
  if (sheet === 'stats') renderSheet();
  syncHash();
});
window.addEventListener('resize', debounce(() => map3d?.resize(), 150));

/* ----------------------------------------------------------------- boot */

document.body.dataset.mode = '2d';
renderAll();
{
  const v = map2d.getView();
  showCoord(v.lon, v.lat);
}
if (state.mode === '3d') {
  const { replay: asked, city } = state;
  const view = { lon: state.lon, lat: state.lat, resolution: zoomToRes(state.zoom), rotation: 0 };
  state = { ...state, mode: '2d' };
  void switchMode('3d').then(() => (asked ? openReplay(asked) : city ? openCity(view) : undefined));
}

// Read-only hook for the end-to-end smoke test.
(window as unknown as { __mapViewer: unknown }).__mapViewer = {
  get mode() {
    return state.mode;
  },
  get view() {
    return currentView();
  },
  get visibleLayers() {
    return state.stack.filter((s) => s.visible).map((s) => s.id);
  },
  get year() {
    return layers3d.year;
  },
  get replay() {
    const r = map3d?.replay;
    return r ? { key: replay.key, t: r.t, playing: r.playing, selected: r.selected } : null;
  },
  get city() {
    return map3d?.city ? { ready: map3d.city.ready } : null;
  },
  /** Cesium viewer for automated checks (null until 3D has been opened). */
  get viewer3d() {
    return map3d?.viewer ?? null;
  },
};
