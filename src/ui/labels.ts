/** Display labels for feature attributes shown in the info panel. */
export const PROPERTY_LABELS: Record<string, string> = {
  name: '이름',
  use: '용도',
  floors: '지상 층수',
  heightM: '높이(m)',
  builtYear: '준공 연도',
  baseM: '지반 높이(m)',
  gu: '구',
  dong: '동',
  city: '시',
  roadClass: '도로 구분',
  widthM: '도로 폭(m)',
  purpose: '설치 목적',
  installedYear: '설치 연도',
  type: '형식',
  road: '노선',
  areaM2: '면적(m²)',
  areaKm2: '면적(km²)',
};

export const HIDDEN_PROPERTIES = new Set(['kind']);

export function formatValue(key: string, value: unknown): string {
  if (typeof value === 'number') {
    if (key === 'builtYear' || key === 'installedYear') return String(value);
    return value.toLocaleString('ko-KR', { maximumFractionDigits: 2 });
  }
  return String(value ?? '-');
}
