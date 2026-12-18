export function formatLength(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '-';
  return meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${meters.toFixed(1)} m`;
}

export function formatArea(squareMeters: number): string {
  if (!Number.isFinite(squareMeters) || squareMeters < 0) return '-';
  return squareMeters >= 1_000_000 ? `${(squareMeters / 1_000_000).toFixed(3)} km²` : `${Math.round(squareMeters).toLocaleString('ko-KR')} m²`;
}

export function formatScale(denominator: number): string {
  if (!Number.isFinite(denominator) || denominator <= 0) return '-';
  const rounded = denominator >= 10_000 ? Math.round(denominator / 100) * 100 : Math.round(denominator / 10) * 10;
  return `1:${rounded.toLocaleString('ko-KR')}`;
}

export function parseScale(text: string): number | null {
  const digits = text.replace(/^\s*1\s*:\s*/, '').replace(/[,\s]/g, '');
  const n = Number(digits);
  return Number.isFinite(n) && n >= 100 && n <= 5_000_000 ? n : null;
}
