/** True for an absolute http(s) URL: the only links opened from stored values (e.g. LinkedIn, website). */
export function isOpenableUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    return ["http:", "https:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}
