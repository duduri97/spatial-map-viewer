/**
 * Replays recorded requests: where each one is at a moment, without any drawing.
 * The times spent waiting, in the database and in total are the measured ones. Only the flight between a
 * building and the server is made up, so that a request of 5 ms can be seen at all.
 */

export type RecordKey = 'pool' | 'day';
export type Version = 'before' | 'after';

/** Milliseconds. `tag`: pool: s small tile, w wide tile. day: the server, 0 or 1. */
export interface Call {
  at: number;
  total: number;
  wait: number;
  hold: number;
  tag: string;
  ok: boolean;
}

export const FLY_MS = 700;
export const CONNECTIONS = 10;
export const DAY_LIMIT = 200;

/** Lines of `at,total,wait,hold,tag,status`; lines starting with # are notes. */
export function parseRecord(text: string): Call[] {
  return text
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const [at, total, wait, hold, tag, status] = l.split(',');
      return { at: Number(at), total: Number(total), wait: Number(wait), hold: Number(hold), tag, ok: status === '200' };
    })
    .sort((a, b) => a.at - b.at);
}

export type Phase = 'coming' | 'waiting' | 'database' | 'rest' | 'leaving';
export interface Spot {
  phase: Phase;
  /** 0 to 1 through a flight. */
  k: number;
}
/** Where a request is at `t`, or null when it is not on the way. */
export function spotAt(c: Call, t: number): Spot | null {
  const d = t - c.at;
  if (d < -FLY_MS || d > c.total + FLY_MS) return null;
  if (d < 0) return { phase: 'coming', k: 1 + d / FLY_MS };
  if (d < c.wait) return { phase: 'waiting', k: 0 };
  if (d < c.wait + c.hold) return { phase: 'database', k: 0 };
  if (d < c.total) return { phase: 'rest', k: 0 };
  return { phase: 'leaving', k: (d - c.total) / FLY_MS };
}

/** Gives each request a connection, the one free for longest. The recording does not say which one it was. */
export function assignConnections(calls: Call[], n = CONNECTIONS): number[] {
  const freeAt = Array<number>(n).fill(-Infinity);
  const slots = Array<number>(calls.length).fill(0);
  const order = calls.map((c, i) => [c.at + c.wait, i] as const).sort((a, b) => a[0] - b[0]);
  for (const [from, i] of order) {
    const slot = freeAt.indexOf(Math.min(...freeAt));
    slots[i] = slot;
    freeAt[slot] = Math.max(freeAt[slot], from + calls[i].hold);
  }
  return slots;
}

export interface Moment {
  /** Indexes of the requests waiting for a connection, the oldest first. */
  waiting: number[];
  busy: number;
}
export function momentAt(calls: Call[], t: number): Moment {
  const waiting: number[] = [];
  let busy = 0;
  calls.forEach((c, i) => {
    const phase = spotAt(c, t)?.phase;
    if (phase === 'waiting') waiting.push(i);
    else if (phase === 'database') busy++;
  });
  return { waiting, busy: Math.min(busy, CONNECTIONS) };
}

export interface Count {
  passed: [number, number];
  refused: number;
}
/** Answers given up to `t`, for each server. */
export function countAt(calls: Call[], t: number): Count {
  const count: Count = { passed: [0, 0], refused: 0 };
  for (const c of calls) {
    if (c.at + c.total > t) continue;
    if (c.ok) count.passed[c.tag === '1' ? 1 : 0]++;
    else count.refused++;
  }
  return count;
}

/** The time within which 95 of 100 were answered, counted the same way as in the benchmark. */
export function p95(calls: Call[]): number {
  const v = calls.map((c) => c.total).sort((a, b) => a - b);
  return v.length ? v[Math.max(0, Math.ceil(v.length * 0.95) - 1)] : Number.NaN;
}
export const lengthOf = (calls: Call[]): number => Math.max(0, ...calls.map((c) => c.at + c.total)) + FLY_MS;

/** The request worth a look: the one that waited longest, or the first one over the promise (or refused). */
export function tellingCall(key: RecordKey, calls: Call[]): number {
  if (key === 'pool') {
    const small = calls.map((c, i) => [c, i] as const).filter(([c]) => c.tag === 's');
    return small.reduce((a, b) => (b[0].total > a[0].total ? b : a))[1];
  }
  const refused = calls.findIndex((c) => !c.ok);
  let passed = 0;
  const over = calls.findIndex((c) => c.ok && ++passed > DAY_LIMIT);
  return over >= 0 && over < (refused < 0 ? Infinity : refused) ? over : refused;
}

export function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}초` : ms >= 10 ? `${Math.round(ms)}ms` : `${ms.toFixed(1)}ms`;
}
