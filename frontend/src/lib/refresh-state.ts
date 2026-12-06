export function refreshState(lastUpdated: number | null, failed: boolean) {
  if (lastUpdated === null) return failed ? 'unavailable' : 'loading';
  return failed ? 'stale' : 'current';
}
