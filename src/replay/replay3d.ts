/** Draws a recording over the 3D city: requests leave buildings, reach the server in the middle and go back. */
import {
  Cartesian2,
  Cartesian3,
  Color,
  CallbackPositionProperty,
  CallbackProperty,
  ColorMaterialProperty,
  type Entity,
  HorizontalOrigin,
  LabelStyle,
  type PointPrimitive,
  PointPrimitiveCollection,
  SceneTransforms,
  VerticalOrigin,
  type Viewer,
} from 'cesium';

import { AREA_SIZE_M, YEAR_MIN, mulberry32, toLocal, toLonLat, type SampleData } from '../geo/sampleData';
import { CONNECTIONS, DAY_LIMIT, assignConnections, countAt, lengthOf, momentAt, spotAt, type Call, type RecordKey, type Version } from './replay';

const C = AREA_SIZE_M / 2;
const COLORS = {
  fast: Color.fromCssColorString('#4ade80'),
  slow: Color.fromCssColorString('#fbbf24'),
  late: Color.fromCssColorString('#fb7185'),
  idle: Color.fromCssColorString('#475569'),
  busy: Color.fromCssColorString('#38bdf8'),
  server: Color.fromCssColorString('#818cf8'),
};
const RING_M = 34;
const TOWER_M = 130;
const PICK_PX = 26;
const FONT = '700 15px Pretendard, system-ui, sans-serif';

type Local = [east: number, north: number, up: number];

export interface Playing {
  key: RecordKey;
  version: Version;
  calls: Call[];
}

export class Replay3D {
  t = 0;
  playing = false;
  selected = -1;
  private now: Playing | null = null;
  private slots: number[] = [];
  private overLimit = new Set<number>();
  private length = 0;
  private readonly roofs: Local[];
  private readonly points: PointPrimitiveCollection;
  private readonly pool: PointPrimitive[] = [];
  private shown: number[] = [];
  private statics: Entity[] = [];
  private frame = 0;
  private last = 0;
  private busySlots = new Set<number>();
  private count = countAt([], 0);
  private waiting: number[] = [];

  constructor(
    private readonly viewer: Viewer,
    data: SampleData,
    private readonly ground: (lon: number, lat: number) => number,
    private readonly onTick: () => void,
  ) {
    const rnd = mulberry32(7);
    this.roofs = data.building.features
      .filter((f) => f.properties.builtYear <= YEAR_MIN)
      .map((f): Local => {
        const ring = f.geometry.coordinates as [number, number][][];
        const [e0, n0] = toLocal(...ring[0][0]);
        const [e1, n1] = toLocal(...ring[0][2]);
        return [(e0 + e1) / 2, (n0 + n1) / 2, f.properties.heightM];
      })
      .filter(([e, n]) => Math.hypot(e - C, n - C) < 900)
      .map((r) => [rnd(), r] as const)
      .sort((a, b) => a[0] - b[0])
      .map(([, r]) => r);
    this.points = viewer.scene.primitives.add(new PointPrimitiveCollection()) as PointPrimitiveCollection;
  }

  get duration(): number {
    return this.length;
  }

  load(next: Playing): void {
    this.now = next;
    this.slots = next.key === 'pool' ? assignConnections(next.calls) : [];
    this.length = lengthOf(next.calls);
    this.selected = -1;
    this.overLimit.clear();
    if (next.key === 'day') {
      let passed = 0;
      next.calls.forEach((c, i) => {
        if (c.ok && ++passed > DAY_LIMIT) this.overLimit.add(i);
      });
    }
    this.buildStatics();
    this.seek(0);
  }

  /** The request went through although the promised limit had been used up. */
  isOverLimit(i: number): boolean {
    return this.overLimit.has(i);
  }

  play(on: boolean): void {
    this.playing = on;
    window.cancelAnimationFrame(this.frame);
    if (!on) return;
    if (this.t >= this.length) this.t = 0;
    this.last = performance.now();
    const step = (now: number) => {
      // A tab that was in the background goes on from where it stopped.
      this.t = Math.min(this.length, this.t + Math.min(100, now - this.last));
      this.last = now;
      if (this.t >= this.length) this.playing = false;
      this.draw();
      this.onTick();
      if (this.playing) this.frame = window.requestAnimationFrame(step);
    };
    this.frame = window.requestAnimationFrame(step);
  }

  seek(t: number): void {
    this.t = Math.max(0, Math.min(this.length, t));
    this.draw();
    this.onTick();
  }

  select(i: number): void {
    this.selected = i;
    this.draw();
  }

  /** The request nearest to a point on the screen, or -1. */
  pick(position: Cartesian2): number {
    let best = -1;
    let bestPx = PICK_PX;
    this.shown.forEach((i, k) => {
      const at = SceneTransforms.worldToWindowCoordinates(this.viewer.scene, this.pool[k].position);
      const px = at ? Cartesian2.distance(at, position) : Infinity;
      if (px < bestPx) [best, bestPx] = [i, px];
    });
    return best;
  }

  /** The ground moved (the terrain was switched or its height changed). */
  refresh(): void {
    if (!this.now) return;
    this.buildStatics();
    this.draw();
  }

  destroy(): void {
    this.play(false);
    this.clearStatics();
    this.viewer.scene.primitives.remove(this.points);
    this.viewer.scene.requestRender();
  }

  private place([e, n, up]: Local): Cartesian3 {
    const [lon, lat] = toLonLat(e, n);
    return Cartesian3.fromDegrees(lon, lat, this.ground(lon, lat) + up);
  }

  private server(tag: string): Local {
    return this.now?.key === 'day' ? [C + (tag === '1' ? 150 : -150), C, 30] : [C, C, 40];
  }

  private slotAt(slot: number, up: number): Local {
    const a = (slot / CONNECTIONS) * Math.PI * 2;
    return [C + RING_M * Math.sin(a), C + RING_M * Math.cos(a), up];
  }

  /** The line of waiting requests runs along the road towards the viewer. */
  private queueAt(k: number): Local {
    return [C + (k % 2 ? 9 : -9), C - 70 - Math.floor(k / 2) * 20, 10];
  }

  private local(i: number, c: Call): Local {
    const spot = spotAt(c, this.t);
    if (!spot) return [C, C, 0];
    if (spot.phase === 'waiting' && this.now?.key === 'pool') return this.queueAt(Math.max(0, this.waiting.indexOf(i)));
    if (spot.phase === 'database' && this.now?.key === 'pool') return this.slotAt(this.slots[i], 34);
    const server = this.server(c.tag);
    if (spot.phase !== 'coming' && spot.phase !== 'leaving') return server;
    const roof = this.roofs[i % this.roofs.length];
    const k = spot.phase === 'coming' ? spot.k : 1 - spot.k;
    const arc = Math.sin(Math.PI * k) * 90;
    return [roof[0] + (server[0] - roof[0]) * k, roof[1] + (server[1] - roof[1]) * k, roof[2] + (server[2] - roof[2]) * k + arc];
  }

  private color(i: number, c: Call): Color {
    if (this.now?.key === 'day') {
      if (this.t < c.at + c.total) return COLORS.fast;
      return !c.ok ? COLORS.idle : this.overLimit.has(i) ? COLORS.late : COLORS.fast;
    }
    const spent = Math.min(c.total, Math.max(0, this.t - c.at));
    return spent > 300 ? COLORS.late : spent > 60 ? COLORS.slow : COLORS.fast;
  }

  private draw(): void {
    const calls = this.now?.calls ?? [];
    this.count = countAt(calls, this.t);
    this.waiting = this.now?.key === 'pool' ? momentAt(calls, this.t).waiting : [];
    this.busySlots.clear();
    this.shown = [];
    calls.forEach((c, i) => {
      const spot = spotAt(c, this.t);
      if (!spot) return;
      if (spot.phase === 'database') this.busySlots.add(this.slots[i]);
      this.shown.push(i);
    });
    while (this.pool.length < this.shown.length) {
      this.pool.push(this.points.add({ disableDepthTestDistance: Number.POSITIVE_INFINITY, outlineColor: Color.WHITE }));
    }
    this.pool.forEach((p, k) => {
      p.show = k < this.shown.length;
      if (!p.show) return;
      const i = this.shown[k];
      const picked = i === this.selected;
      p.position = this.place(this.local(i, calls[i]));
      p.color = this.color(i, calls[i]);
      p.pixelSize = (calls[i].tag === 'w' ? 15 : 9) + (picked ? 6 : 0);
      p.outlineWidth = picked ? 4 : 1;
    });
    this.viewer.scene.requestRender();
  }

  private clearStatics(): void {
    for (const e of this.statics) this.viewer.entities.remove(e);
    this.statics = [];
  }

  private column(at: Local, radius: number, height: () => number, color: () => Color): void {
    const [lon, lat] = toLonLat(at[0], at[1]);
    const base = this.ground(lon, lat);
    const tall = () => Math.max(0.5, height());
    this.statics.push(
      this.viewer.entities.add({
        position: new CallbackPositionProperty(() => Cartesian3.fromDegrees(lon, lat, base + at[2] + tall() / 2), false),
        cylinder: {
          length: new CallbackProperty(tall, false),
          topRadius: radius,
          bottomRadius: radius,
          material: new ColorMaterialProperty(new CallbackProperty(color, false)),
        },
      }),
    );
  }

  private label(at: Local, text: () => string): void {
    this.statics.push(
      this.viewer.entities.add({
        position: this.place(at),
        label: {
          text: new CallbackProperty(text, false),
          font: FONT,
          fillColor: Color.WHITE,
          outlineColor: Color.fromCssColorString('#0f172a'),
          outlineWidth: 5,
          style: LabelStyle.FILL_AND_OUTLINE,
          horizontalOrigin: HorizontalOrigin.CENTER,
          verticalOrigin: VerticalOrigin.BOTTOM,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      }),
    );
  }

  private buildStatics(): void {
    this.clearStatics();
    if (!this.now) return;
    const { key, version } = this.now;
    if (key === 'pool') {
      this.column([C, C, 0], 15, () => 34, () => COLORS.server.withAlpha(0.9));
      for (let s = 0; s < CONNECTIONS; s++) {
        this.column(this.slotAt(s, 0), 6, () => (this.busySlots.has(s) ? 26 : 8), () => (this.busySlots.has(s) ? COLORS.busy : COLORS.idle));
      }
      this.label([C, C, 58], () => `연결 ${this.busySlots.size}/${CONNECTIONS} 사용 중`);
      this.label([C, C - 88, 26], () => (this.waiting.length ? `기다리는 요청 ${this.waiting.length}` : ''));
      return;
    }
    const tall = (n: number) => (n / DAY_LIMIT) * TOWER_M;
    for (const tag of ['0', '1'] as const) {
      const [e, n] = this.server(tag);
      const s = Number(tag) as 0 | 1;
      this.column([e, n, 0], 20, () => 24, () => COLORS.server.withAlpha(0.9));
      if (version === 'before') {
        this.column([e, n, 24], 13, () => tall(this.count.passed[s]), () => COLORS.busy);
        this.label([e, n, 40 + TOWER_M], () => `서버 ${s + 1} · ${this.count.passed[s]}건`);
      } else this.label([e, n, 44], () => `서버 ${s + 1}`);
    }
    if (version === 'after') {
      this.column([C, C, 0], 16, () => tall(this.count.passed[0] + this.count.passed[1]), () => COLORS.busy);
      this.label([C, C, 14 + TOWER_M], () => `함께 쓰는 장부 · ${this.count.passed[0] + this.count.passed[1]}건`);
    }
  }
}
