import { describe, expect, it } from 'vitest';
import { DAY_LIMIT, FLY_MS, assignConnections, countAt, formatMs, lengthOf, momentAt, p95, parseRecord, spotAt, tellingCall, type Call } from './replay';

const call = (at: number, total: number, wait = 0, hold = 0, tag = 's', ok = true): Call => ({ at, total, wait, hold, tag, ok });

describe('one request', () => {
  const c = call(1000, 100, 60, 30);
  it('comes, waits, uses the database, finishes and leaves', () => {
    expect([1000 - FLY_MS, 1000, 1059, 1060, 1089, 1090, 1100].map((t) => spotAt(c, t)?.phase)).toEqual(['coming', 'waiting', 'waiting', 'database', 'database', 'rest', 'leaving']);
    expect(spotAt(c, 1000 - FLY_MS)?.k).toBe(0);
    expect(spotAt(c, 1100 + FLY_MS / 2)?.k).toBe(0.5);
  });
  it('is nowhere before and after', () => {
    expect(spotAt(c, 1000 - FLY_MS - 1)).toBeNull();
    expect(spotAt(c, 1100 + FLY_MS + 1)).toBeNull();
  });
});

describe('many requests', () => {
  it('never gives one connection to two at the same time', () => {
    const calls = Array.from({ length: 6 }, (_, i) => call(i, 50, i < 2 ? 0 : 20, 20));
    const slots = assignConnections(calls, 2);
    expect(slots.slice(0, 2).sort()).toEqual([0, 1]);
    expect(new Set(slots)).toEqual(new Set([0, 1]));
  });
  it('lists who waits, the oldest first', () => {
    const calls = [call(0, 100, 0, 90), call(10, 100, 80, 10), call(20, 100, 80, 10)];
    expect(momentAt(calls, 50)).toEqual({ waiting: [1, 2], busy: 1 });
  });
  it('counts the answers of each server', () => {
    const calls = [call(0, 5, 0, 0, '0'), call(1, 5, 0, 0, '1'), call(2, 5, 0, 0, '0', false), call(50, 5, 0, 0, '1')];
    expect(countAt(calls, 20)).toEqual({ passed: [1, 1], refused: 1 });
  });
  it('points at the slowest small one, the first over the limit, or the first refused', () => {
    expect(tellingCall('pool', [call(0, 900, 0, 0, 'w'), call(1, 5), call(2, 80)])).toBe(2);
    const day = (limit: number) => Array.from({ length: 300 }, (_, i) => call(i, 1, 0, 0, String(i % 2), i < limit));
    expect(tellingCall('day', day(300))).toBe(DAY_LIMIT);
    expect(tellingCall('day', day(DAY_LIMIT))).toBe(DAY_LIMIT);
  });
});

describe('a recording', () => {
  it('is read in order of time, without the notes', () => {
    const calls = parseRecord('# at,total,wait,hold,tag,status\n20,3.5,1,2,w,200\r\n10,2,0,0,1,429\n');
    expect(calls).toEqual([call(10, 2, 0, 0, '1', false), call(20, 3.5, 1, 2, 'w')]);
    expect(lengthOf(calls)).toBe(23.5 + FLY_MS);
  });
  it('gives the 95th of 100 and readable times', () => {
    expect(p95(Array.from({ length: 100 }, (_, i) => call(0, i + 1)))).toBe(95);
    expect([5.26, 885.4, 1072].map(formatMs)).toEqual(['5.3ms', '885ms', '1.1초']);
  });
});
