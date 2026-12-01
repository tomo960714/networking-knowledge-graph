/**
 * Changes query parameters of the current page through the History API
 * (Next.js syncs useSearchParams without a server round trip), keeping every
 * other parameter, e.g. `?selected=`. A new history entry is added only when
 * the address actually changes, so Back undoes one step.
 */
export function pushSearchParams(changes: Record<string, string | null>): void {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  const next = `${url.pathname}${url.search}`;
  if (next !== `${window.location.pathname}${window.location.search}`) window.history.pushState(null, "", next);
}
