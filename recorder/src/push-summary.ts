/** One line per Ring push: what it was, how long after the visit started it came, and whether it already says "person". */
export function pushSummary(data: Record<string, string> | undefined, now: number): string {
  const parse = (k: string) => { try { return JSON.parse(data?.[k] ?? '{}'); } catch { return {}; } };
  const cat = parse('android_config').category ?? 'no category';
  const ding = parse('data').event?.ding;
  const at = Date.parse(ding?.created_at ?? '');
  return `${cat}: ${Number.isFinite(at) ? `${((now - at) / 1000).toFixed(1)} s after it started` : 'no start time'}, ${ding?.detection_type ?? ding?.subtype ?? 'no detection type'}`;
}
