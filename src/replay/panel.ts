/** Controls of the replay: which recording, before or after, the time bar and the card of one request. */
import type { Map3D } from '../map3d';
import { $, esc } from '../ui/dom';
import { countAt, formatMs, p95, parseRecord, tellingCall, type Call, type RecordKey, type Version } from './replay';
import type { Replay3D } from './replay3d';

const DOCS = 'https://github.com/duduri97/spatial-openapi-sdk/blob/main/docs/';

interface RecordInfo {
  title: string;
  emoji: string;
  doc: string;
  lookAt: string;
  lines: Record<Version, string>;
  load: Record<Version, () => Promise<{ default: string }>>;
}
export const RECORDS: Record<RecordKey, RecordInfo> = {
  pool: {
    title: '연결 10개',
    emoji: '🛵',
    doc: `${DOCS}CONNECTION_POOL_BENCHMARK.md`,
    lookAt: '가장 오래 걸린 요청',
    lines: {
      before: '넓은 지도가 연결을 오래 쥐어 짧은 요청도 줄을 섭니다.',
      after: '넓은 지도를 미리 합쳐 두니 연결이 금방 돌아옵니다.',
    },
    load: { before: () => import('./records/pool-before.csv?raw'), after: () => import('./records/pool-after.csv?raw') },
  },
  day: {
    title: '서버 두 대',
    emoji: '📒',
    doc: `${DOCS}TWO_SERVER_LIMITS.md`,
    lookAt: '한도를 넘은 첫 요청',
    lines: {
      before: '서버마다 따로 세어 200건 한도가 두 배로 뚫립니다.',
      after: '두 서버가 장부 하나를 같이 써서 200건에서 멈춥니다.',
    },
    load: { before: () => import('./records/day-before.csv?raw'), after: () => import('./records/day-after.csv?raw') },
  },
};
export const isRecordKey = (v: unknown): v is RecordKey => v === 'pool' || v === 'day';

const VERSIONS: [Version, string][] = [['before', '고치기 전'], ['after', '고친 뒤']];

/** The one number that tells a recording from the other. */
export function headline(key: RecordKey, calls: Call[]): string {
  if (key === 'pool') return formatMs(p95(calls.filter((c) => c.tag === 's')));
  const { passed } = countAt(calls, Infinity);
  return `${passed[0] + passed[1]}건`;
}

export class ReplayPanel {
  key: RecordKey | null = null;
  private version: Version = 'before';
  private calls: Record<Version, Call[]> | null = null;
  private scene: Replay3D | null = null;
  private map: Map3D | null = null;

  /** Returns false when another recording was asked for while this one was loading. */
  async open(map: Map3D, key: RecordKey): Promise<boolean> {
    this.key = key;
    const { load } = RECORDS[key];
    const [before, after] = await Promise.all([load.before(), load.after()]);
    if (this.key !== key) return false;
    this.map = map;
    this.calls = { before: parseRecord(before.default), after: parseRecord(after.default) };
    this.version = 'before';
    this.start();
    return true;
  }

  close(): void {
    this.map?.closeReplay();
    this.key = this.calls = this.scene = null;
    this.card(-1);
  }

  private start(): void {
    if (!this.map || !this.key || !this.calls) return;
    this.scene = this.map.openReplay(
      { key: this.key, version: this.version, calls: this.calls[this.version] },
      () => this.tick(),
      (i) => this.pick(i),
    );
    this.card(-1);
    this.scene.play(!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  setVersion(version: Version): void {
    this.version = version;
    this.start();
  }

  toggle(): void {
    this.scene?.play(!this.scene.playing);
    this.tick();
  }

  seek(t: number): void {
    this.scene?.play(false);
    this.scene?.seek(t);
  }

  /** Stops at the request worth a look and opens its card. */
  showTelling(): void {
    if (!this.key || !this.calls || !this.scene) return;
    const i = tellingCall(this.key, this.calls[this.version]);
    const c = this.calls[this.version][i];
    if (!c) return;
    this.seek(this.key === 'pool' ? c.at + c.wait * 0.8 : c.at + c.total + 20);
    this.pick(i);
  }

  pick(i: number): void {
    if (i >= 0) this.scene?.play(false);
    this.scene?.select(i);
    this.card(i);
    this.tick();
  }

  html(): string {
    if (!this.key) return '';
    const r = RECORDS[this.key];
    const calls = this.calls;
    const small = this.key === 'pool' ? '<small>짧은 요청 100건 중 95건이 끝난 시간</small>' : '<small>600건을 보냈을 때 통과</small>';
    return `<p class="rp-line">${esc(r.lines[this.version])}</p>
      <div class="rp-switch" role="radiogroup" aria-label="고치기 전과 후">${VERSIONS.map(
        ([v, name]) =>
          `<button type="button" role="radio" data-replay-version="${v}" aria-checked="${v === this.version}"><span>${name}</span><b>${calls ? headline(this.key as RecordKey, calls[v]) : '…'}</b></button>`,
      ).join('')}</div>
      ${small}
      <div class="rp-bar"><button type="button" class="play" data-action="replay-play" aria-label="재생"></button>
        <input type="range" class="rp-range" min="0" max="${Math.ceil(this.scene?.duration ?? 1)}" step="10" value="${this.scene?.t ?? 0}" aria-label="기록 시간" />
        <button type="button" class="pill-btn" data-action="replay-look">${esc(r.lookAt)}</button></div>
      <p class="rp-foot"><a href="${r.doc}">측정한 기록</a> · 실제 속도 · 날아가는 모습만 연출</p>`;
  }

  /** Moves the bar and the play button without drawing the panel again. */
  private tick(): void {
    const range = document.querySelector<HTMLInputElement>('.rp-range');
    const play = document.querySelector<HTMLElement>('[data-action="replay-play"]');
    if (!range || !play || !this.scene) return;
    range.value = String(this.scene.t);
    range.setAttribute('aria-valuetext', `${(this.scene.t / 1000).toFixed(1)}초`);
    const text = this.scene.playing ? '❚❚' : '▶';
    if (play.textContent !== text) {
      play.textContent = text;
      play.setAttribute('aria-label', this.scene.playing ? '재생 멈춤' : '재생');
    }
  }

  private card(i: number): void {
    const el = $('#call-card');
    const c = this.key && this.calls ? this.calls[this.version][i] : undefined;
    el.hidden = !c;
    if (!c) return;
    const close = '<button type="button" class="icon-btn" data-action="replay-uncall" aria-label="닫기">✕</button>';
    if (this.key === 'day') {
      const what = !c.ok ? ['거절', '오늘 한도 200건을 다 썼습니다.'] : this.scene?.isOverLimit(i) ? ['통과', '200건을 넘었는데도 통과했습니다.'] : ['통과', '한도 안의 요청입니다.'];
      el.innerHTML = `${close}<strong>서버 ${Number(c.tag) + 1} · ${what[0]} · ${formatMs(c.total)}</strong><p>${what[1]}</p>`;
      return;
    }
    const parts: [string, string, number][] = [
      ['wait', '줄 서기', c.wait],
      ['hold', '데이터베이스', c.hold],
      ['rest', '그 밖', Math.max(0, c.total - c.wait - c.hold)],
    ];
    el.innerHTML = `${close}<strong>${c.tag === 'w' ? '넓은 지도' : '동네 지도'} · ${formatMs(c.total)}</strong>
      <div class="cc-bar" aria-hidden="true">${parts.map(([k, , ms]) => `<span class="cc-${k}" style="flex:${ms}"></span>`).join('')}</div>
      <ul>${parts.map(([k, name, ms]) => `<li><i class="cc-${k}"></i>${name} <b>${formatMs(ms)}</b></li>`).join('')}</ul>`;
  }
}
